import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpException,
  Inject,
  Param,
  Post,
  Put,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { z } from 'zod';
import { NeedsModule } from '../access/modules';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { pushDeviceBody } from '../notify/push-device';
import { codeHash } from '../notify/telegram';

// OpenAPI `getMyNotifications` … `testMyNotifications` (M02, ADR-0019 §7): хүн бүр зөвхөн өөрийн мэдэгдлийг тохируулна.

const LINK_TTL_MIN = 10;

const Time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, { error: 'quiet_hours: цаг HH:MM' });
const SettingsBody = z.strictObject({
  email_enabled: z.boolean(),
  telegram_enabled: z.boolean(),
  min_severity: z.enum(['info', 'warning', 'critical'], { error: 'min_severity: info | warning | critical' }),
  quiet_hours: z
    .strictObject({ from: Time, to: Time })
    .refine((q) => q.from !== q.to, { error: 'quiet_hours: эхлэх, дуусах цаг ижил байна' })
    .nullable(),
});
const TestBody = z.strictObject({ channel: z.enum(['email', 'telegram', 'push'], { error: 'channel: email | telegram | push' }) });

const GET_SQL = `SELECT u.email, coalesce(u.timezone, t.timezone) AS timezone, coalesce(s.email_enabled, false) AS email_enabled,
      coalesce(s.telegram_enabled, false) AS telegram_enabled, s.telegram_chat_id IS NOT NULL AS linked, s.telegram_name,
      coalesce(s.min_severity, 'warning') AS min_severity,
      to_char(s.quiet_from, 'HH24:MI') AS quiet_from, to_char(s.quiet_to, 'HH24:MI') AS quiet_to,
      u.morning_brief
    FROM users u JOIN tenants t ON t.id = u.tenant_id
    LEFT JOIN user_notification_settings s ON s.tenant_id = u.tenant_id AND s.user_id = u.id
   WHERE u.tenant_id = $1 AND u.id = $2`;
// Хоёр алхам: `ON CONFLICT DO UPDATE` бол оруулах мөрөө (чатгүй, telegram_enabled=true) CHECK эхэлж татгалзана.
const ENSURE_SQL = `INSERT INTO user_notification_settings (tenant_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`;
const PUT_SQL = `UPDATE user_notification_settings SET email_enabled = $3, telegram_enabled = $4, min_severity = $5,
    quiet_from = $6::time, quiet_to = $7::time, updated_at = now() WHERE tenant_id = $1 AND user_id = $2`;
const LINKED_SQL = `SELECT telegram_chat_id IS NOT NULL AS linked FROM user_notification_settings
   WHERE tenant_id = $1 AND user_id = $2 FOR UPDATE`;
const CODE_SQL = `INSERT INTO user_notification_settings (tenant_id, user_id, telegram_code_hash, telegram_code_expires_at)
  VALUES ($1, $2, $3, now() + $4 * interval '1 minute')
  ON CONFLICT (tenant_id, user_id) DO UPDATE
    SET telegram_code_hash = excluded.telegram_code_hash, telegram_code_expires_at = excluded.telegram_code_expires_at
  RETURNING telegram_code_expires_at AS expires_at`;
const UNLINK_SQL = `UPDATE user_notification_settings SET telegram_enabled = false, telegram_chat_id = NULL, telegram_name = NULL,
    telegram_code_hash = NULL, telegram_code_expires_at = NULL, updated_at = now() WHERE tenant_id = $1 AND user_id = $2`;
/** Нэг хүний хөтчүүд: хамгийн удаан харагдаагүйг хасна. */
const MAX_PUSH_DEVICES = 10;
// Нэг хөтөч нэг хүнд: дараагийн хүн нэвтэрч асаавал өмнөхөөс нь шилжинэ.
const PUSH_UPSERT_SQL = `INSERT INTO user_push_devices AS d (tenant_id, user_id, endpoint, p256dh, auth, session_id) VALUES ($1, $2, $3, $4, $5, $6)
  ON CONFLICT (tenant_id, endpoint) DO UPDATE
    SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, session_id = excluded.session_id, seen_at = clock_timestamp()
  RETURNING d.id::text AS id`;
const PUSH_TRIM_SQL = `DELETE FROM user_push_devices WHERE tenant_id = $1 AND id IN (
  SELECT id FROM user_push_devices WHERE tenant_id = $1 AND user_id = $2
   ORDER BY seen_at DESC, id OFFSET ${String(MAX_PUSH_DEVICES)})`;
const PUSH_DELETE_SQL = 'DELETE FROM user_push_devices WHERE tenant_id = $1 AND user_id = $2 AND id = $3::uuid';
const PUSH_COUNT_SQL = 'SELECT count(*)::int AS n FROM user_push_devices WHERE tenant_id = $1 AND user_id = $2';
const USER_LOCK_SQL = 'SELECT 1 FROM users WHERE tenant_id = $1 AND id = $2 FOR NO KEY UPDATE';
const RECENT_SQL = `SELECT 1 FROM alert_deliveries WHERE tenant_id = $1 AND user_id = $2 AND channel = $3 AND event = 'test'
     AND alert_started_at > now() - interval '15 seconds' LIMIT 1`;
const TEST_SQL = `INSERT INTO alert_deliveries (tenant_id, user_id, channel, event, alert_started_at, expires_at)
  VALUES ($1, $2, $3, 'test', now(), now() + interval '5 minutes') RETURNING id::text AS id`;
/** Суваг бүрийн сүүлийн туршилт. */
const LAST_TEST_SQL = `SELECT DISTINCT ON (channel) channel, status, error FROM alert_deliveries
   WHERE tenant_id = $1 AND user_id = $2 AND event = 'test' ORDER BY channel, alert_started_at DESC`;

interface Row {
  email: string;
  timezone: string;
  email_enabled: boolean;
  telegram_enabled: boolean;
  linked: boolean;
  telegram_name: string | null;
  min_severity: string;
  quiet_from: string | null;
  quiet_to: string | null;
  morning_brief: boolean;
}
interface TestState {
  status: string;
  error: string | null;
}
export interface MyNotifications {
  email: { address: string; enabled: boolean; last_test: TestState | null };
  telegram: { available: boolean; linked: boolean; name: string | null; enabled: boolean; last_test: TestState | null };
  push: { public_key: string | null; devices: number; last_test: TestState | null };
  min_severity: string;
  quiet_hours: { from: string; to: string } | null;
  timezone: string;
  /** Админ асаасан эсэх (ADR-0050); хүн өөрөө өөрчлөхгүй. */
  morning_brief: boolean;
}

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}

@NeedsModule('alerts')
@Controller('v1/me/notifications')
export class MeNotificationsController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  get(@CurrentPrincipal() p: Principal): Promise<MyNotifications> {
    return this.db.withTenant(p.tenantId, (tx) => this.read(tx, p));
  }

  @Put()
  async put(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<MyNotifications> {
    const b = parse(SettingsBody, body);
    return this.db.withTenant(p.tenantId, async (tx) => {
      if (b.telegram_enabled) {
        const [s] = await tx.query<{ linked: boolean }>(LINKED_SQL, [p.tenantId, p.userId]);
        if (!s?.linked) throw new UnprocessableEntityException('Эхлээд Telegram-аа холбоно уу');
      }
      await tx.query(ENSURE_SQL, [p.tenantId, p.userId]);
      await tx.query(PUT_SQL, [
        p.tenantId,
        p.userId,
        b.email_enabled,
        b.telegram_enabled,
        b.min_severity,
        b.quiet_hours?.from ?? null,
        b.quiet_hours?.to ?? null,
      ]);
      return this.read(tx, p);
    });
  }

  /** Нэг удаагийн холбоос. Санд зөвхөн hash; өмнөх код хүчингүй болно. */
  @Post('telegram-link')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async link(@CurrentPrincipal() p: Principal): Promise<{ url: string; expires_at: string }> {
    const bot = this.env.TELEGRAM_BOT_USERNAME;
    if (!bot) throw new ServiceUnavailableException('Telegram мэдэгдэл энэ системд тохируулагдаагүй байна');
    const code = randomBytes(24).toString('base64url');
    const [row] = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<{ expires_at: Date }>(CODE_SQL, [p.tenantId, p.userId, codeHash(code), LINK_TTL_MIN]),
    );
    if (!row) throw new Error('код хадгалагдсангүй');
    return { url: `https://t.me/${bot}?start=${code}`, expires_at: row.expires_at.toISOString() };
  }

  @Delete('telegram-link')
  @HttpCode(204)
  async unlink(@CurrentPrincipal() p: Principal): Promise<void> {
    await this.db.withTenant(p.tenantId, (tx) => tx.query(UNLINK_SQL, [p.tenantId, p.userId]));
  }

  /** Энэ хөтчид push асаана; давтан дуудахад ижил id. */
  @Post('push-devices')
  @HttpCode(200)
  async addPushDevice(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<{ id: string }> {
    const b = parse(pushDeviceBody({ allowLocal: this.env.PUSH_ALLOW_LOCAL }), body);
    if (!this.env.VAPID_PUBLIC_KEY) throw new ServiceUnavailableException('Push мэдэгдэл энэ системд тохируулагдаагүй байна');
    return this.db.withTenant(p.tenantId, async (tx) => {
      // Түвшин, чимээгүй цагийн анхдагч утга энэ мөрөөс.
      await tx.query(ENSURE_SQL, [p.tenantId, p.userId]);
      const [row] = await tx.query<{ id: string }>(PUSH_UPSERT_SQL, [p.tenantId, p.userId, b.endpoint, b.p256dh, b.auth, p.sessionId ?? null]);
      if (!row) throw new Error('төхөөрөмж хадгалагдсангүй');
      await tx.query(PUSH_TRIM_SQL, [p.tenantId, p.userId]);
      return row;
    });
  }

  @Delete('push-devices/:device_id')
  @HttpCode(204)
  async removePushDevice(@CurrentPrincipal() p: Principal, @Param('device_id') id: string): Promise<void> {
    const device = parse(z.uuid({ error: 'device_id: UUID биш' }), id);
    await this.db.withTenant(p.tenantId, (tx) => tx.query(PUSH_DELETE_SQL, [p.tenantId, p.userId, device]));
  }

  /** Дараалалд орно; үр дүн нь `getMyNotifications`-ийн `last_test`-д. */
  @Post('test')
  @HttpCode(202)
  async test(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<{ id: string }> {
    const { channel } = parse(TestBody, body);
    return this.db.withTenant(p.tenantId, async (tx) => {
      await tx.query(USER_LOCK_SQL, [p.tenantId, p.userId]);
      if (channel === 'telegram') {
        const [s] = await tx.query<{ linked: boolean }>(LINKED_SQL, [p.tenantId, p.userId]);
        if (!s?.linked) throw new ConflictException('Эхлээд Telegram-аа холбоно уу');
      }
      if (channel === 'push' && (await this.pushDevices(tx, p)) === 0) throw new ConflictException('Эхлээд компьютерын мэдэгдлийг асаана уу');
      if ((await tx.query(RECENT_SQL, [p.tenantId, p.userId, channel])).length > 0) {
        throw new HttpException('Туршилтын мэдэгдлийг 15 секундэд нэг удаа илгээнэ', 429);
      }
      const [row] = await tx.query<{ id: string }>(TEST_SQL, [p.tenantId, p.userId, channel]);
      if (!row) throw new Error('мөр нэмэгдсэнгүй');
      return row;
    });
  }

  private async pushDevices(tx: TenantTx, p: Principal): Promise<number> {
    const [r] = await tx.query<{ n: number }>(PUSH_COUNT_SQL, [p.tenantId, p.userId]);
    return r?.n ?? 0;
  }

  private async read(tx: TenantTx, p: Principal): Promise<MyNotifications> {
    const [r] = await tx.query<Row>(GET_SQL, [p.tenantId, p.userId]);
    if (!r) throw new Error('хэрэглэгч олдсонгүй');
    const tests = await tx.query<TestState & { channel: string }>(LAST_TEST_SQL, [p.tenantId, p.userId]);
    const lastTest = (channel: string): TestState | null => {
      const t = tests.find((x) => x.channel === channel);
      return t ? { status: t.status, error: t.error } : null;
    };
    return {
      email: { address: r.email, enabled: r.email_enabled, last_test: lastTest('email') },
      telegram: {
        available: this.env.TELEGRAM_BOT_USERNAME !== undefined,
        linked: r.linked,
        name: r.telegram_name,
        enabled: r.telegram_enabled,
        last_test: lastTest('telegram'),
      },
      push: { public_key: this.env.VAPID_PUBLIC_KEY ?? null, devices: await this.pushDevices(tx, p), last_test: lastTest('push') },
      min_severity: r.min_severity,
      quiet_hours: r.quiet_from === null || r.quiet_to === null ? null : { from: r.quiet_from, to: r.quiet_to },
      timezone: r.timezone,
      morning_brief: r.morning_brief,
    };
  }
}
