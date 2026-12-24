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
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { API_KEY_SCOPES, type ApiKeyScope, newApiKey, SCOPE_PERMISSION } from '../auth/api-key';
import { USAGE_DAYS } from '../auth/key-usage';
import { NeedsModule } from '../access/modules';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';

// OpenAPI `listApiKeys` … `revokeApiKey` (docs/16 «Нэвтрэлт ба эрх», ADR-0021 §8). Webhook-той адил: `users.manage` эрхтэй,
// бүх машиныг харах хүн л удирдана. Түлхүүр үүсгэгчийнхээ эрхээс хэтрэхгүй. Түлхүүрийг нэг л удаа харуулна.

export const MAX_API_KEYS = 20;

const Ip = z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()], { error: 'allowed_ips: IP хаяг эсвэл CIDR биш' });
const FIELDS = {
  name: z.string().trim().min(1, { error: 'name: хоосон байж болохгүй' }).max(100, { error: 'name: 100 тэмдэгтээс урт' }),
  scopes: z
    .array(z.enum(API_KEY_SCOPES, { error: `scopes: ${API_KEY_SCOPES.join(' | ')}` }))
    .min(1, { error: 'scopes: дор хаяж нэгийг сонгоно' })
    .transform((v) => API_KEY_SCOPES.filter((s) => v.includes(s))),
  // null — бүх машин.
  group_ids: z
    .array(z.guid({ error: 'group_ids: UUID биш' }).toLowerCase())
    .min(1, { error: 'group_ids: дор хаяж нэг бүлэг, эсвэл null' })
    .max(50, { error: 'group_ids: 50-аас олон' })
    .transform((v) => [...new Set(v)])
    .nullable(),
  allowed_ips: z.array(z.string().trim().pipe(Ip)).max(20, { error: 'allowed_ips: 20-оос олон' }),
  expires_at: z.iso
    .datetime({ offset: true, error: 'expires_at: ISO 8601 цаг биш' })
    .refine((v) => Date.parse(v) > Date.now(), { error: 'expires_at: өнгөрсөн цаг' })
    .nullable(),
};
const CreateBody = z.strictObject({
  ...FIELDS,
  group_ids: FIELDS.group_ids.default(null),
  allowed_ips: FIELDS.allowed_ips.default([]),
  expires_at: FIELDS.expires_at.default(null),
});
const UsageQuery = z.strictObject({
  days: z.coerce.number().int().min(1).max(USAGE_DAYS, { error: `days: 1–${String(USAGE_DAYS)}` }).default(30),
});
const UpdateBody = z
  .strictObject(FIELDS)
  .partial()
  .refine((b) => Object.keys(b).length > 0, { error: 'өөрчлөх талбар алга' });
const RotateBody = z.strictObject({ keep_previous: z.boolean().default(true) });

const COLS = `k.id::text AS id, k.name, k.key_hint, k.scopes, k.unit_access, k.allowed_ips::text[] AS allowed_ips, k.expires_at,
    k.last_used_at, host(k.last_used_ip) AS last_used_ip, k.created_at,
    CASE WHEN k.previous_expires_at > now() THEN k.previous_expires_at END AS previous_expires_at,
    CASE WHEN k.expires_at <= now() THEN 'expired'
         WHEN greatest(k.renewed_at, k.last_used_at) <= now() - interval '90 days' THEN 'idle' ELSE 'active' END AS status,
    (SELECT u.display_name FROM users u WHERE u.tenant_id = k.tenant_id AND u.id = k.created_by) AS created_by,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name) ORDER BY g.name, g.id), '[]')
       FROM api_key_groups x JOIN unit_groups g ON g.tenant_id = x.tenant_id AND g.id = x.group_id
      WHERE x.tenant_id = k.tenant_id AND x.api_key_id = k.id) AS groups,
    (SELECT jsonb_build_object('requests', coalesce(sum(s.requests), 0), 'errors', coalesce(sum(s.requests) FILTER (WHERE s.status >= 400), 0))
       FROM api_key_usage s JOIN tenants t ON t.id = s.tenant_id
      WHERE s.tenant_id = k.tenant_id AND s.api_key_id = k.id AND s.day > (now() AT TIME ZONE t.timezone)::date - 30) AS usage_30d`;
const LIST_SQL = `SELECT ${COLS} FROM api_keys k WHERE k.tenant_id = $1 AND k.revoked_at IS NULL ORDER BY k.name, k.id`;
const GET_SQL = `SELECT ${COLS} FROM api_keys k WHERE k.tenant_id = $1 AND k.id = $2::uuid AND k.revoked_at IS NULL`;
const LOCK_SQL = 'SELECT 1 FROM api_keys WHERE tenant_id = $1 AND id = $2::uuid AND revoked_at IS NULL FOR UPDATE';
const COUNT_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('api_keys:' || $1, 0))`;
const COUNT_SQL = 'SELECT count(*)::int AS n FROM api_keys WHERE tenant_id = $1 AND revoked_at IS NULL';
const USAGE_SQL = `SELECT d.day::date::text AS date, s.status, s.requests::float8 AS requests
  FROM tenants t
  CROSS JOIN LATERAL generate_series((now() AT TIME ZONE t.timezone)::date - ($3::int - 1), (now() AT TIME ZONE t.timezone)::date, interval '1 day') AS d(day)
  LEFT JOIN api_key_usage s ON s.tenant_id = t.id AND s.api_key_id = $2::uuid AND s.day = d.day::date
 WHERE t.id = $1 ORDER BY d.day, s.status`;
// `10.0.0.5/24` гэж бичсэн ч сүлжээгээр нь: cidr төрөл илүү битийг зөвшөөрдөггүй.
const IPS = (n: string): string => `ARRAY(SELECT DISTINCT network(x::inet) FROM unnest(${n}::text[]) x)`;
const INSERT_SQL = `INSERT INTO api_keys
    (tenant_id, name, key_hash, key_hint, scopes, unit_access, allowed_ips, expires_at, created_by)
  VALUES ($1, $2, $3, $4, $5, $6, ${IPS('$7')}, $8, $9) RETURNING id::text AS id`;
const UPDATE_SQL = `UPDATE api_keys SET name = $3, scopes = $4, unit_access = $5, allowed_ips = ${IPS('$6')}, expires_at = $7,
    updated_at = now()
   WHERE tenant_id = $1 AND id = $2::uuid`;
const CLEAR_GROUPS_SQL = 'DELETE FROM api_key_groups WHERE tenant_id = $1 AND api_key_id = $2::uuid';
const GROUPS_SQL = `INSERT INTO api_key_groups (tenant_id, api_key_id, group_id)
  SELECT g.tenant_id, $2::uuid, g.id FROM unit_groups g WHERE g.tenant_id = $1 AND g.id = ANY($3::uuid[]) RETURNING 1`;
const ROTATE_SQL = `UPDATE api_keys SET
    previous_hash = CASE WHEN $5 THEN key_hash END,
    previous_expires_at = CASE WHEN $5 THEN now() + interval '7 days' END,
    key_hash = $3, key_hint = $4, renewed_at = now(), updated_at = now()
   WHERE tenant_id = $1 AND id = $2::uuid`;
const REVOKE_SQL = `UPDATE api_keys SET revoked_at = now(), revoked_by = $3, previous_hash = NULL, previous_expires_at = NULL,
    updated_at = now()
   WHERE tenant_id = $1 AND id = $2::uuid AND revoked_at IS NULL RETURNING 1`;

interface Row {
  id: string;
  name: string;
  key_hint: string;
  scopes: string[];
  unit_access: 'all' | 'groups';
  allowed_ips: string[];
  expires_at: Date | null;
  last_used_at: Date | null;
  last_used_ip: string | null;
  created_at: Date;
  previous_expires_at: Date | null;
  status: 'active' | 'expired' | 'idle';
  created_by: string | null;
  groups: { id: string; name: string }[];
  usage_30d: { requests: number; errors: number };
}
export interface ApiKeyUsage {
  /** Өдөр бүр, хүсэлтгүй өдөр ч орно. Байгууллагын цагийн бүсээр. */
  days: { date: string; requests: number; errors: number }[];
  statuses: { status: number; requests: number }[];
}
export interface ApiKeyView {
  id: string;
  name: string;
  hint: string;
  scopes: string[];
  groups: { id: string; name: string }[] | null;
  allowed_ips: string[];
  expires_at: string | null;
  status: 'active' | 'expired' | 'idle';
  last_used_at: string | null;
  last_used_ip: string | null;
  previous_expires_at: string | null;
  created_at: string;
  created_by: string | null;
  usage_30d: { requests: number; errors: number };
}

const iso = (d: Date | null): string | null => d?.toISOString() ?? null;
const view = (r: Row): ApiKeyView => ({
  id: r.id,
  name: r.name,
  hint: r.key_hint,
  scopes: r.scopes,
  groups: r.unit_access === 'all' ? null : r.groups,
  // Нэг хаягийг `/32`, `/128`-гүй, бичсэн хэлбэрээр нь.
  allowed_ips: r.allowed_ips.map((x) => x.replace(x.includes(':') ? /\/128$/ : /\/32$/, '')),
  expires_at: iso(r.expires_at),
  status: r.status,
  last_used_at: iso(r.last_used_at),
  last_used_ip: r.last_used_ip,
  previous_expires_at: iso(r.previous_expires_at),
  created_at: r.created_at.toISOString(),
  created_by: r.created_by,
  usage_30d: r.usage_30d,
});

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}
function keyId(raw: string): string {
  const r = z.guid().safeParse(raw);
  if (!r.success) throw new BadRequestException('key_id: UUID биш');
  return r.data.toLowerCase();
}
const isUniqueViolation = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && 'code' in err && err.code === '23505';

@NeedsModule('integration')
@Controller('v1/api-keys')
export class ApiKeysController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  private static manage(p: Principal): void {
    if (!p.permissions.includes('users.manage') || p.unitAccess !== 'all') throw new ForbiddenException();
  }
  /** Түлхүүрт үлдэх бүх scope-ийн эрх хүнд өөрт нь байна. */
  private static grant(p: Principal, scopes: readonly string[]): void {
    if (!scopes.every((s) => p.permissions.includes(SCOPE_PERMISSION[s as ApiKeyScope]))) throw new ForbiddenException('Өөрт байхгүй эрхийг түлхүүрт өгөх боломжгүй');
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal): Promise<{ data: ApiKeyView[] }> {
    ApiKeysController.manage(p);
    const rows = await this.db.withTenant(p.tenantId, (tx) => tx.query<Row>(LIST_SQL, [p.tenantId]));
    return { data: rows.map(view) };
  }

  /** Өдөр, хариуны кодоор. Сүүлийн 10 секундийн хүсэлт хараахан ороогүй байж болно. */
  @Get(':key_id/usage')
  @Header('Cache-Control', 'no-store')
  async usage(@CurrentPrincipal() p: Principal, @Param('key_id') raw: string, @Query() query: unknown): Promise<ApiKeyUsage> {
    ApiKeysController.manage(p);
    const id = keyId(raw);
    const { days } = parse(UsageQuery, query);
    const rows = await this.db.withTenant(p.tenantId, async (tx) => {
      await this.load(tx, p, id);
      return tx.query<{ date: string; status: number | null; requests: number | null }>(USAGE_SQL, [p.tenantId, id, days]);
    });
    const byDay = new Map<string, ApiKeyUsage['days'][number]>();
    const byStatus = new Map<number, number>();
    for (const r of rows) {
      const d = byDay.get(r.date) ?? { date: r.date, requests: 0, errors: 0 };
      byDay.set(r.date, d);
      if (r.status === null || r.requests === null) continue;
      d.requests += r.requests;
      if (r.status >= 400) d.errors += r.requests;
      byStatus.set(r.status, (byStatus.get(r.status) ?? 0) + r.requests);
    }
    return {
      days: [...byDay.values()],
      statuses: [...byStatus].map(([status, requests]) => ({ status, requests })).sort((a, b) => b.requests - a.requests || a.status - b.status),
    };
  }

  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async create(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<{ api_key: ApiKeyView; key: string }> {
    ApiKeysController.manage(p);
    const b = parse(CreateBody, body);
    ApiKeysController.grant(p, b.scopes);
    const { key, hash, hint } = newApiKey(p.tenantId);
    return this.named(() =>
      this.db.withTenant(p.tenantId, async (tx) => {
        await tx.query(COUNT_LOCK_SQL, [p.tenantId]);
        const [c] = await tx.query<{ n: number }>(COUNT_SQL, [p.tenantId]);
        if ((c?.n ?? 0) >= MAX_API_KEYS) throw new ConflictException(`Түлхүүр ${String(MAX_API_KEYS)}-оос олон байж болохгүй`);
        const [r] = await tx.query<{ id: string }>(INSERT_SQL, [
          p.tenantId, b.name, hash, hint, b.scopes, b.group_ids ? 'groups' : 'all', b.allowed_ips, b.expires_at, p.userId,
        ]);
        if (!r) throw new Error('түлхүүр үүссэнгүй');
        await this.setGroups(tx, p, r.id, b.group_ids);
        return { api_key: await this.load(tx, p, r.id), key };
      }),
    );
  }

  @Patch(':key_id')
  async update(@CurrentPrincipal() p: Principal, @Param('key_id') raw: string, @Body() body: unknown): Promise<ApiKeyView> {
    ApiKeysController.manage(p);
    const id = keyId(raw);
    const b = parse(UpdateBody, body);
    return this.named(() =>
      this.db.withTenant(p.tenantId, async (tx) => {
        await tx.query(LOCK_SQL, [p.tenantId, id]);
        const old = await this.load(tx, p, id);
        ApiKeysController.grant(p, b.scopes ?? old.scopes);
        const access = b.group_ids === undefined ? (old.groups ? 'groups' : 'all') : b.group_ids ? 'groups' : 'all';
        await tx.query(UPDATE_SQL, [
          p.tenantId,
          id,
          b.name ?? old.name,
          b.scopes ?? old.scopes,
          access,
          b.allowed_ips ?? old.allowed_ips,
          b.expires_at === undefined ? old.expires_at : b.expires_at,
        ]);
        if (b.group_ids !== undefined) {
          await tx.query(CLEAR_GROUPS_SQL, [p.tenantId, id]);
          await this.setGroups(tx, p, id, b.group_ids);
        }
        return this.load(tx, p, id);
      }),
    );
  }

  /** Шинэ түлхүүр. Хуучин нь 7 хоног зэрэг ажиллана; алдагдсан бол `keep_previous: false` — шууд хүчингүй. */
  @Post(':key_id/rotate')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async rotate(
    @CurrentPrincipal() p: Principal,
    @Param('key_id') raw: string,
    @Body() body: unknown,
  ): Promise<{ api_key: ApiKeyView; key: string }> {
    ApiKeysController.manage(p);
    const id = keyId(raw);
    const { keep_previous } = parse(RotateBody, body ?? {});
    const { key, hash, hint } = newApiKey(p.tenantId);
    return this.db.withTenant(p.tenantId, async (tx) => {
      await tx.query(LOCK_SQL, [p.tenantId, id]);
      const old = await this.load(tx, p, id);
      ApiKeysController.grant(p, old.scopes);
      // Хугацаа хэвээр үлддэг тул шинэ түлхүүр нь ч ажиллахгүй байх байсан.
      if (old.status === 'expired') {
        throw new ConflictException('Түлхүүрийн хугацаа дууссан. Эхлээд хугацааг нь сунгана уу');
      }
      await tx.query(ROTATE_SQL, [p.tenantId, id, hash, hint, keep_previous]);
      return { api_key: await this.load(tx, p, id), key };
    });
  }

  /** Цуцлах: шууд хүчингүй, сэргээхгүй. Мөр нь захиалгын түүхэнд нэрээр үлдэнэ. */
  @Delete(':key_id')
  @HttpCode(204)
  async revoke(@CurrentPrincipal() p: Principal, @Param('key_id') raw: string): Promise<void> {
    ApiKeysController.manage(p);
    const id = keyId(raw);
    const gone = await this.db.withTenant(p.tenantId, (tx) => tx.query(REVOKE_SQL, [p.tenantId, id, p.userId]));
    if (gone.length === 0) throw new NotFoundException();
  }

  private async load(tx: TenantTx, p: Principal, id: string): Promise<ApiKeyView> {
    const [r] = await tx.query<Row>(GET_SQL, [p.tenantId, id]);
    if (!r) throw new NotFoundException();
    return view(r);
  }

  private async setGroups(tx: TenantTx, p: Principal, id: string, groups: string[] | null): Promise<void> {
    if (!groups) return;
    const n = (await tx.query(GROUPS_SQL, [p.tenantId, id, groups])).length;
    if (n !== groups.length) throw new BadRequestException('group_ids: бүлэг олдсонгүй');
  }

  private async named<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('Ийм нэртэй түлхүүр байна');
      throw err;
    }
  }
}
