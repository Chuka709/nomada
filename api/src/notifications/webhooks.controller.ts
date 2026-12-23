import { randomBytes, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  HttpException,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { z } from 'zod';
import { Uuid } from '../alerts/rule-schema';
import { NeedsModule } from '../access/modules';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { webhookUrlProblem } from '../notify/net-guard';
import { seal, webhookContext } from '../notify/secret-box';

// OpenAPI `listWebhooks` … `retryWebhookDelivery` (docs/16 «Webhook», ADR-0019 §7). Байгууллагын бүх машины мэдээлэл
// гадагш гардаг тул `users.manage` эрхтэй, бүх машиныг харах хэрэглэгч л удирдана. Түлхүүрийг нэг л удаа харуулна.

export const MAX_WEBHOOKS = 10;

export const WEBHOOK_EVENTS = [
  'alert.triggered',
  'alert.resolved',
  'order.status_changed',
  'order.arrived',
  'order.delivered',
] as const;
const FIELDS = {
  name: z.string().trim().min(1, { error: 'name: хоосон байж болохгүй' }).max(100, { error: 'name: 100 тэмдэгтээс урт' }),
  url: z.string().trim().max(2000, { error: 'url: хэт урт' }),
  enabled: z.boolean(),
  min_severity: z.enum(['info', 'warning', 'critical'], { error: 'min_severity: info | warning | critical' }),
  include_location: z.boolean(),
  events: z
    .array(z.enum(WEBHOOK_EVENTS, { error: `events: ${WEBHOOK_EVENTS.join(' | ')}` }))
    .min(1, { error: 'events: дор хаяж нэгийг сонгоно' })
    .transform((v) => WEBHOOK_EVENTS.filter((e) => v.includes(e))),
};
const CreateBody = z.strictObject({
  ...FIELDS,
  enabled: FIELDS.enabled.default(true),
  min_severity: FIELDS.min_severity.default('info'),
  include_location: FIELDS.include_location.default(false),
  events: FIELDS.events.default(['alert.triggered', 'alert.resolved']),
});
const UpdateBody = z
  .strictObject(FIELDS)
  .partial()
  .refine((b) => Object.keys(b).length > 0, { error: 'өөрчлөх талбар алга' });

const COLS = `id::text AS id, name, url, enabled, min_severity, include_location, events, created_at, failing_since, auto_disabled_at,
    consecutive_failures`;
const LIST_SQL = `SELECT ${COLS} FROM webhooks WHERE tenant_id = $1 ORDER BY name, id`;
const GET_SQL = `SELECT ${COLS} FROM webhooks WHERE tenant_id = $1 AND id = $2::uuid FOR UPDATE`;
const COUNT_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('webhooks:' || $1, 0))`;
const COUNT_SQL = 'SELECT count(*)::int AS n FROM webhooks WHERE tenant_id = $1';
const INSERT_SQL = `INSERT INTO webhooks (tenant_id, id, name, url, enabled, min_severity, include_location, secret_encrypted, created_by, events)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING ${COLS}`;
// Хаяг солих, дахин асаах: өмнөх алдааны тоолуур шинэ хүлээн авагчид хамаагүй.
const UPDATE_SQL = `UPDATE webhooks SET name = $3, url = $4, enabled = $5, min_severity = $6, include_location = $7, events = $9, updated_at = now(),
    consecutive_failures = CASE WHEN $8 THEN 0 ELSE consecutive_failures END,
    failing_since = CASE WHEN $8 THEN NULL ELSE failing_since END,
    blocked_until = CASE WHEN $8 THEN NULL ELSE blocked_until END,
    auto_disabled_at = CASE WHEN $8 THEN NULL ELSE auto_disabled_at END
   WHERE tenant_id = $1 AND id = $2::uuid RETURNING ${COLS}`;
const SECRET_SQL = 'UPDATE webhooks SET secret_encrypted = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2::uuid';
const DELETE_SQL = 'DELETE FROM webhooks WHERE tenant_id = $1 AND id = $2::uuid RETURNING 1';
const RECENT_SQL = `SELECT 1 FROM alert_deliveries WHERE tenant_id = $1 AND webhook_id = $2::uuid AND event = 'test'
     AND alert_started_at > now() - interval '15 seconds' LIMIT 1`;
const TEST_SQL = `INSERT INTO alert_deliveries (tenant_id, webhook_id, channel, event, alert_started_at, expires_at)
  VALUES ($1, $2::uuid, 'webhook', 'test', now(), now() + interval '5 minutes') RETURNING id::text AS id`;
const LOG_SQL = `SELECT d.id::text AS id, d.event, d.status, d.attempts, d.response_code, d.duration_ms, d.error, d.created_at,
      d.finished_at, d.next_attempt_at, d.alert_id::text AS alert_id, a.rule_name, u.name AS unit_name,
      d.payload -> 'order' AS "order", d.payload #>> '{unit,name}' AS order_unit
    FROM alert_deliveries d
    LEFT JOIN alerts a ON a.tenant_id = d.tenant_id AND a.id = d.alert_id AND a.started_at = d.alert_started_at
    LEFT JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id
   WHERE d.tenant_id = $1 AND d.webhook_id = $2::uuid AND d.channel = 'webhook'
   ORDER BY d.created_at DESC, d.id LIMIT 50`;
const RETRY_SQL = `UPDATE alert_deliveries SET status = 'pending', attempts = 0, next_attempt_at = now(),
      expires_at = now() + interval '24 hours', finished_at = NULL, error = NULL, response_code = NULL, duration_ms = NULL
   WHERE tenant_id = $1 AND webhook_id = $2::uuid AND id = $3::uuid AND channel = 'webhook' AND event NOT IN ('test', 'webhook_disabled')
     AND status IN ('sent', 'failed') RETURNING 1`;

interface Row {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  min_severity: string;
  include_location: boolean;
  events: string[];
  created_at: Date;
  failing_since: Date | null;
  auto_disabled_at: Date | null;
  consecutive_failures: number;
}
interface LogRow {
  id: string;
  event: string;
  status: string;
  attempts: number;
  response_code: number | null;
  duration_ms: number | null;
  error: string | null;
  created_at: Date;
  finished_at: Date | null;
  next_attempt_at: Date;
  alert_id: string | null;
  rule_name: string | null;
  unit_name: string | null;
  order: { id: string; number: number; external_id: string | null; status: string } | null;
  order_unit: string | null;
}
interface WebhookView {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  min_severity: string;
  include_location: boolean;
  events: string[];
  created_at: string;
  failing_since: string | null;
  auto_disabled_at: string | null;
}
interface DeliveryView {
  id: string;
  event: string;
  status: string;
  attempts: number;
  response_code: number | null;
  duration_ms: number | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
  next_attempt_at: string | null;
  alert: { id: string; rule_name: string; unit_name: string } | null;
  order: { id: string; number: number; external_id: string | null; status: string; unit_name: string | null } | null;
}

const view = (r: Row): WebhookView => ({
  id: r.id,
  name: r.name,
  url: r.url,
  enabled: r.enabled,
  min_severity: r.min_severity,
  include_location: r.include_location,
  events: r.events,
  created_at: r.created_at.toISOString(),
  failing_since: r.failing_since?.toISOString() ?? null,
  auto_disabled_at: r.auto_disabled_at?.toISOString() ?? null,
});

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}
function uuid(raw: string, name: string): string {
  const r = Uuid.safeParse(raw);
  if (!r.success) throw new BadRequestException(`${name}: UUID биш`);
  return r.data;
}
const isUniqueViolation = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && 'code' in err && err.code === '23505';

@NeedsModule('integration')
@Controller('v1/webhooks')
export class WebhooksController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private static manage(p: Principal): void {
    if (!p.permissions.includes('users.manage') || p.unitAccess !== 'all') throw new ForbiddenException();
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal): Promise<{ data: WebhookView[] }> {
    WebhooksController.manage(p);
    const rows = await this.db.withTenant(p.tenantId, (tx) => tx.query<Row>(LIST_SQL, [p.tenantId]));
    return { data: rows.map(view) };
  }

  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async create(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<{ webhook: WebhookView; secret: string }> {
    WebhooksController.manage(p);
    const b = parse(CreateBody, body);
    this.assertUrl(b.url);
    const id = randomUUID();
    const { secret, box } = this.newSecret(p.tenantId, id);
    const row = await this.named(() =>
      this.db.withTenant(p.tenantId, async (tx) => {
        await tx.query(COUNT_LOCK_SQL, [p.tenantId]);
        const [c] = await tx.query<{ n: number }>(COUNT_SQL, [p.tenantId]);
        if ((c?.n ?? 0) >= MAX_WEBHOOKS) throw new ConflictException(`Webhook ${String(MAX_WEBHOOKS)}-аас олон байж болохгүй`);
        const [r] = await tx.query<Row>(INSERT_SQL, [
          p.tenantId, id, b.name, b.url, b.enabled, b.min_severity, b.include_location, box, p.userId, b.events,
        ]);
        if (!r) throw new Error('webhook үүссэнгүй');
        return r;
      }),
    );
    return { webhook: view(row), secret };
  }

  @Patch(':webhook_id')
  async update(@CurrentPrincipal() p: Principal, @Param('webhook_id') raw: string, @Body() body: unknown): Promise<WebhookView> {
    WebhooksController.manage(p);
    const id = uuid(raw, 'webhook_id');
    const b = parse(UpdateBody, body);
    if (b.url !== undefined) this.assertUrl(b.url);
    return this.named(() =>
      this.db.withTenant(p.tenantId, async (tx) => {
        const old = await this.load(tx, p, id);
        const url = b.url ?? old.url;
        const enabled = b.enabled ?? old.enabled;
        const [r] = await tx.query<Row>(UPDATE_SQL, [
          p.tenantId,
          id,
          b.name ?? old.name,
          url,
          enabled,
          b.min_severity ?? old.min_severity,
          b.include_location ?? old.include_location,
          url !== old.url || (enabled && !old.enabled),
          b.events ?? old.events,
        ]);
        if (!r) throw new NotFoundException();
        return view(r);
      }),
    );
  }

  /** Хүргэлтийн бүртгэл, хүлээгдэж буй мөртэй нь хамт. */
  @Delete(':webhook_id')
  @HttpCode(204)
  async remove(@CurrentPrincipal() p: Principal, @Param('webhook_id') raw: string): Promise<void> {
    WebhooksController.manage(p);
    const id = uuid(raw, 'webhook_id');
    const gone = await this.db.withTenant(p.tenantId, (tx) => tx.query(DELETE_SQL, [p.tenantId, id]));
    if (gone.length === 0) throw new NotFoundException();
  }

  @Post(':webhook_id/secret')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async rotate(@CurrentPrincipal() p: Principal, @Param('webhook_id') raw: string): Promise<{ secret: string }> {
    WebhooksController.manage(p);
    const id = uuid(raw, 'webhook_id');
    const { secret, box } = this.newSecret(p.tenantId, id);
    await this.db.withTenant(p.tenantId, async (tx) => {
      await this.load(tx, p, id);
      await tx.query(SECRET_SQL, [p.tenantId, id, box]);
    });
    return { secret };
  }

  @Post(':webhook_id/test')
  @HttpCode(202)
  async test(@CurrentPrincipal() p: Principal, @Param('webhook_id') raw: string): Promise<{ id: string }> {
    WebhooksController.manage(p);
    const id = uuid(raw, 'webhook_id');
    return this.db.withTenant(p.tenantId, async (tx) => {
      await this.load(tx, p, id);
      if ((await tx.query(RECENT_SQL, [p.tenantId, id])).length > 0) {
        throw new HttpException('Туршилтыг 15 секундэд нэг удаа илгээнэ', 429);
      }
      const [row] = await tx.query<{ id: string }>(TEST_SQL, [p.tenantId, id]);
      if (!row) throw new Error('мөр нэмэгдсэнгүй');
      return row;
    });
  }

  @Get(':webhook_id/deliveries')
  @Header('Cache-Control', 'no-store')
  async deliveries(@CurrentPrincipal() p: Principal, @Param('webhook_id') raw: string): Promise<{ data: DeliveryView[] }> {
    WebhooksController.manage(p);
    const id = uuid(raw, 'webhook_id');
    return this.db.withTenant(p.tenantId, async (tx) => {
      await this.load(tx, p, id);
      const rows = await tx.query<LogRow>(LOG_SQL, [p.tenantId, id]);
      return {
        data: rows.map((r) => ({
          id: r.id,
          event: r.event,
          status: r.status,
          attempts: r.attempts,
          response_code: r.response_code,
          duration_ms: r.duration_ms,
          error: r.error,
          created_at: r.created_at.toISOString(),
          finished_at: r.finished_at?.toISOString() ?? null,
          next_attempt_at: r.status === 'pending' ? r.next_attempt_at.toISOString() : null,
          alert: r.alert_id === null ? null : { id: r.alert_id, rule_name: r.rule_name ?? '', unit_name: r.unit_name ?? '' },
          order: r.order && {
            id: r.order.id,
            number: r.order.number,
            external_id: r.order.external_id,
            status: r.order.status,
            unit_name: r.order_unit,
          },
        })),
      };
    });
  }

  @Post(':webhook_id/deliveries/:delivery_id/retry')
  @HttpCode(202)
  async retry(
    @CurrentPrincipal() p: Principal,
    @Param('webhook_id') rawHook: string,
    @Param('delivery_id') rawDelivery: string,
  ): Promise<{ id: string }> {
    WebhooksController.manage(p);
    const id = uuid(rawHook, 'webhook_id');
    const delivery = uuid(rawDelivery, 'delivery_id');
    return this.db.withTenant(p.tenantId, async (tx) => {
      const hook = await this.load(tx, p, id);
      if (!hook.enabled) throw new ConflictException('Webhook унтраалттай байна. Эхлээд асаана уу');
      if ((await tx.query(RETRY_SQL, [p.tenantId, id, delivery])).length === 0) throw new NotFoundException();
      return { id: delivery };
    });
  }

  private async load(tx: TenantTx, p: Principal, id: string): Promise<Row> {
    const [r] = await tx.query<Row>(GET_SQL, [p.tenantId, id]);
    if (!r) throw new NotFoundException();
    return r;
  }

  private assertUrl(url: string): void {
    const problem = webhookUrlProblem(url, { allowLocal: this.env.WEBHOOK_ALLOW_LOCAL });
    if (problem !== null) throw new UnprocessableEntityException(problem);
  }

  private newSecret(tenantId: string, id: string): { secret: string; box: Buffer } {
    const key = this.env.WEBHOOK_SECRET_KEY;
    if (!key) throw new ServiceUnavailableException('Webhook энэ системд тохируулагдаагүй байна');
    const secret = `whsec_${randomBytes(32).toString('base64url')}`;
    return { secret, box: seal(key, secret, webhookContext(tenantId, id)) };
  }

  private async named<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('Ийм нэртэй webhook байна');
      throw err;
    }
  }
}
