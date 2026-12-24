import { createHash } from 'node:crypto';
import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Put,
} from '@nestjs/common';
import { z } from 'zod';
import { AllowInactiveTenant, CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { parse } from '../drivers/shared';
import { type IdpSession, UserIdp } from '../idp/user-idp';
import { RealtimeKick } from '../realtime/realtime-kick';
import { parseUserAgent } from './user-agent';

// OpenAPI `listMySessions` … `endOtherSessions` (M09): хүн бүр зөвхөн өөрийн нэвтэрсэн төхөөрөмжийг. Аль session нээлттэйг
// Keycloak мэднэ; санд зөвхөн хөтчийн нэр, цуцалсан тэмдэг.

const DeviceBody = z.strictObject({
  user_agent: z.string().min(1).max(1_000, { error: 'user_agent: хэт урт' }),
  device_id: z.string().regex(/^[A-Za-z0-9_-]{43}$/, { error: 'device_id: буруу хэлбэр' }).optional(),
});
const MailBody = z.strictObject({ enabled: z.boolean({ error: 'enabled: true эсвэл false' }) });

const DEVICES_SQL = `SELECT session_id, browser, os, mobile FROM user_sessions
   WHERE tenant_id = $1 AND user_id = $2 AND session_id = ANY($3::text[])`;
const RECORD_SQL = `INSERT INTO user_sessions AS s (tenant_id, user_id, session_id, browser, os, mobile, device_hash)
  VALUES ($1, $2, $3, $4, $5, $6, $7)
  ON CONFLICT (tenant_id, user_id, session_id) DO UPDATE SET browser = excluded.browser, os = excluded.os, mobile = excluded.mobile,
    device_hash = coalesce(excluded.device_hash, s.device_hash)`;
// xmax = 0: шинээр нэмэгдсэн мөр, өөрөөр хэлбэл танихгүй хөтөч.
const DEVICE_SQL = `INSERT INTO user_devices (tenant_id, user_id, device_hash) VALUES ($1, $2, $3)
  ON CONFLICT (tenant_id, user_id, device_hash) DO UPDATE SET last_seen_at = now() RETURNING xmax = 0 AS fresh`;
const QUEUE_MAIL_SQL = `INSERT INTO user_login_mails (tenant_id, user_id, session_id)
  SELECT u.tenant_id, u.id, $3 FROM users u WHERE u.tenant_id = $1 AND u.id = $2 AND u.new_device_mail ON CONFLICT DO NOTHING`;
/** Нууц горимоор байнга нэвтэрдэг хүний жагсаалт хязгааргүй өсөхгүй. */
const MAX_DEVICES = 50;
const TRIM_DEVICES_SQL = `DELETE FROM user_devices WHERE tenant_id = $1 AND user_id = $2 AND device_hash IN (
  SELECT device_hash FROM user_devices WHERE tenant_id = $1 AND user_id = $2 ORDER BY last_seen_at DESC, device_hash OFFSET ${String(MAX_DEVICES)})`;
// Гаргасан төхөөрөмж дахин нэвтэрвэл шинэ гэж тооцно. Одоогийн хөтөч өөр session-тойгоо хамт мартагдахгүй.
const OWN_HASH = `(SELECT s.device_hash FROM user_sessions s WHERE s.tenant_id = $1 AND s.user_id = $2 AND s.session_id = $3)`;
const FORGET_SQL = `DELETE FROM user_devices d WHERE d.tenant_id = $1 AND d.user_id = $2 AND d.device_hash IS DISTINCT FROM ${OWN_HASH}
   AND d.device_hash = (SELECT s.device_hash FROM user_sessions s WHERE s.tenant_id = $1 AND s.user_id = $2 AND s.session_id = $4)`;
const FORGET_OTHERS_SQL = `DELETE FROM user_devices d WHERE d.tenant_id = $1 AND d.user_id = $2 AND d.device_hash IS DISTINCT FROM ${OWN_HASH}`;
const MAIL_SQL = 'SELECT new_device_mail AS enabled FROM users WHERE tenant_id = $1 AND id = $2';
const SET_MAIL_SQL = 'UPDATE users SET new_device_mail = $3 WHERE tenant_id = $1 AND id = $2';
// Keycloak-ийн session, access token аль аль нь үүнээс хамаагүй эрт дуусна.
const TRIM_SQL = `DELETE FROM user_sessions WHERE tenant_id = $1 AND user_id = $2
   AND (created_at < now() - interval '90 days' OR revoked_at < now() - interval '1 day') AND session_id <> $3`;
const REVOKE_SQL = `INSERT INTO user_sessions AS s (tenant_id, user_id, session_id, revoked_at)
  SELECT $1, $2, x, now() FROM unnest($3::text[]) x
  ON CONFLICT (tenant_id, user_id, session_id) DO UPDATE SET revoked_at = coalesce(s.revoked_at, excluded.revoked_at)`;
const OTHER_PUSH_SQL = `SELECT count(*)::int AS n FROM user_push_devices
   WHERE tenant_id = $1 AND user_id = $2 AND session_id IS DISTINCT FROM $3`;
const DROP_PUSH_SQL = 'DELETE FROM user_push_devices WHERE tenant_id = $1 AND user_id = $2 AND session_id = $3';
const DROP_OTHER_PUSH_SQL = 'DELETE FROM user_push_devices WHERE tenant_id = $1 AND user_id = $2 AND session_id IS DISTINCT FROM $3';
/** Keycloak руу зэрэг явуулах дуудлага. */
const PARALLEL = 10;

export interface SessionView {
  id: string;
  current: boolean;
  /** `null` — танигдаагүй, эсвэл энэ боломжоос өмнө нэвтэрсэн. */
  browser: string | null;
  os: string | null;
  mobile: boolean;
  ip: string | null;
  started_at: string;
  last_seen_at: string;
}
interface DeviceRow {
  session_id: string;
  browser: string | null;
  os: string | null;
  mobile: boolean;
}

@AllowInactiveTenant()
@Controller('v1/me/sessions')
export class MeSessionsController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(UserIdp) private readonly idp: UserIdp,
    @Inject(RealtimeKick) private readonly realtime: RealtimeKick,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal): Promise<{ data: SessionView[]; other_push_devices: number; new_device_mail: boolean }> {
    const open = await this.idp.sessions(p.sub);
    const { rows, push, mail } = await this.db.withTenant(p.tenantId, async (tx) => {
      const [c] = await tx.query<{ n: number }>(OTHER_PUSH_SQL, [p.tenantId, p.userId, p.sessionId ?? null]);
      const [m] = await tx.query<{ enabled: boolean }>(MAIL_SQL, [p.tenantId, p.userId]);
      return {
        rows: await tx.query<DeviceRow>(DEVICES_SQL, [p.tenantId, p.userId, open.map((s) => s.id)]),
        push: c?.n ?? 0,
        mail: m?.enabled ?? false,
      };
    });
    const devices = new Map(rows.map((r) => [r.session_id, r]));
    const data = open.map((s) => view(s, devices.get(s.id), p.sessionId));
    // Одоогийнх эхэнд, дараа нь сүүлд ашигласнаар.
    data.sort((a, b) => Number(b.current) - Number(a.current) || b.last_seen_at.localeCompare(a.last_seen_at) || a.id.localeCompare(b.id));
    return { data, other_push_devices: push, new_device_mail: mail };
  }

  /** Энэ session-ий хөтөч. Вэб нэвтрэх үед илгээнэ; `device_id` нь танихгүй бол эзэнд нь и-мэйл (асаасан бол). */
  @Put('current')
  @HttpCode(204)
  async record(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<void> {
    const b = parse(DeviceBody, body);
    const d = parseUserAgent(b.user_agent);
    const device = b.device_id === undefined ? null : createHash('sha256').update(b.device_id).digest();
    const sid = current(p);
    await this.db.withTenant(p.tenantId, async (tx) => {
      await tx.query(RECORD_SQL, [p.tenantId, p.userId, sid, d.browser, d.os, d.mobile, device]);
      await tx.query(TRIM_SQL, [p.tenantId, p.userId, sid]);
      if (!device) return;
      const [known] = await tx.query<{ fresh: boolean }>(DEVICE_SQL, [p.tenantId, p.userId, device]);
      if (!known?.fresh) return;
      await tx.query(QUEUE_MAIL_SQL, [p.tenantId, p.userId, sid]);
      await tx.query(TRIM_DEVICES_SQL, [p.tenantId, p.userId]);
    });
  }

  /** Шинэ төхөөрөмжийн и-мэйл: анхнаасаа унтраалттай. */
  @Put('mail')
  @HttpCode(204)
  async setMail(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<void> {
    const { enabled } = parse(MailBody, body);
    await this.db.withTenant(p.tenantId, (tx) => tx.query(SET_MAIL_SQL, [p.tenantId, p.userId, enabled]));
  }

  @Delete(':session_id')
  @HttpCode(204)
  async end(@CurrentPrincipal() p: Principal, @Param('session_id') id: string): Promise<void> {
    const sid = current(p);
    if (id === sid) throw new ConflictException('Энэ төхөөрөмжөөс гарах бол дээд талын цэсний «Гарах»-ыг ашиглана уу');
    // Эзнийг нь шалгана: бусдын session «олдсонгүй».
    if (!(await this.idp.sessions(p.sub)).some((s) => s.id === id)) throw new NotFoundException('Энэ төхөөрөмж аль хэдийн гарсан байна');
    await this.#end(p, [id], async (tx) => {
      await tx.query(DROP_PUSH_SQL, [p.tenantId, p.userId, id]);
      await tx.query(FORGET_SQL, [p.tenantId, p.userId, sid, id]);
    });
  }

  /** Одоогийнхоос бусад бүх session, бусад хөтчийн push. */
  @Delete()
  @HttpCode(204)
  async endOthers(@CurrentPrincipal() p: Principal): Promise<void> {
    const sid = current(p);
    const others = (await this.idp.sessions(p.sub)).filter((s) => s.id !== sid).map((s) => s.id);
    await this.#end(p, others, async (tx) => {
      await tx.query(DROP_OTHER_PUSH_SQL, [p.tenantId, p.userId, sid]);
      await tx.query(FORGET_OTHERS_SQL, [p.tenantId, p.userId, sid]);
    });
  }

  // Эхлээд сан: Keycloak дундаас нь унасан ч төхөөрөмж API-д хүрэхгүй. Дахин дарахад үлдсэнийг нь хаана.
  async #end(p: Principal, ids: string[], forget: (tx: TenantTx) => Promise<unknown>): Promise<void> {
    await this.db.withTenant(p.tenantId, async (tx) => {
      if (ids.length > 0) await tx.query(REVOKE_SQL, [p.tenantId, p.userId, ids]);
      await forget(tx);
    });
    if (ids.length === 0) return;
    await this.realtime.renewQuietly(p.userId);
    for (let i = 0; i < ids.length; i += PARALLEL) {
      await Promise.all(ids.slice(i, i + PARALLEL).map((id) => this.idp.endSession(id)));
    }
  }
}

function current(p: Principal): string {
  if (!p.sessionId) throw new ConflictException('Дахин нэвтэрч байж энэ үйлдлийг хийнэ');
  return p.sessionId;
}
const view = (s: IdpSession, d: DeviceRow | undefined, sid: string | undefined): SessionView => ({
  id: s.id,
  current: s.id === sid,
  browser: d?.browser ?? null,
  os: d?.os ?? null,
  mobile: d?.mobile ?? false,
  ip: s.ipAddress ?? null,
  started_at: new Date(s.start).toISOString(),
  last_seen_at: new Date(s.lastAccess).toISOString(),
});
