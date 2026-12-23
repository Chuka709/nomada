import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { INVITE_TTL_H, loginFromPhone, newInvite } from '../driver-app/invite';
import { parse, pathId } from '../drivers/shared';
import { GROUPS_OK_SQL, TREE_LOCK_SQL } from '../units/units.controller';
import { needConfigure } from './shared';

// OpenAPI `listInstallationJobs` … (ADR-0023 §1): байгууллагын `units.configure` эрхтэй хүн ажил үүсгэж, холбоос өгнө.
// Ажил харагдах нөхцөл: дотор нь хэрэглэгчид харагдахгүй машин байхгүй. Машингүй (зөвхөн шинэ машины) ажлыг үүсгэсэн хүн
// ба бүх машин хардаг хүн харна.

export const MAX_JOB_UNITS = 100;
export const MAX_DAYS = 30;
/** Нэг утсанд байгууллагаас хоногт гаргах PIN шинэчлэх холбоос: тоглоомоор бусдын ажлыг салгахаас. */
export const RESETS_PER_DAY = 3;

const VISIBLE = `(NOT EXISTS (SELECT 1 FROM installation_job_units ju JOIN units u ON u.tenant_id = ju.tenant_id AND u.id = ju.unit_id
             WHERE ju.tenant_id = j.tenant_id AND ju.job_id = j.id AND u.status <> 'deleted'
               AND u.id NOT IN (SELECT unit_id FROM app.visible_unit_ids($2)))
       AND ($3 OR j.created_by = $2 OR EXISTS (SELECT 1 FROM installation_job_units ju
             JOIN units u ON u.tenant_id = ju.tenant_id AND u.id = ju.unit_id AND u.status <> 'deleted'
            WHERE ju.tenant_id = j.tenant_id AND ju.job_id = j.id)))`;
const SELECT = `SELECT j.id::text AS id, j.status, j.expires_at <= now() AS over, j.installer_name, j.installer_login, j.note,
         j.new_unit_limit, j.expires_at, to_char((j.expires_at - interval '1 second') AT TIME ZONE t.timezone, 'YYYY-MM-DD') AS expires_on,
         j.installer_id IS NOT NULL AS linked, j.accepted_at, j.detached_at, j.closed_at, j.created_at,
         c.display_name AS created_by, j.result_note,
         (SELECT count(*)::int FROM installation_job_units ju JOIN units u ON u.tenant_id = ju.tenant_id AND u.id = ju.unit_id
           WHERE ju.tenant_id = j.tenant_id AND ju.job_id = j.id AND u.status <> 'deleted' AND ju.finished_at IS NOT NULL) AS finished_units,
         (SELECT i.expires_at FROM installation_invites i WHERE i.tenant_id = j.tenant_id AND i.job_id = j.id
             AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()) AS invite_expires_at,
         coalesce((SELECT json_agg(json_build_object('id', u.id, 'name', u.name, 'plate_number', u.plate_number) ORDER BY u.name, u.id)
            FROM installation_job_units ju JOIN units u ON u.tenant_id = ju.tenant_id AND u.id = ju.unit_id
           WHERE ju.tenant_id = j.tenant_id AND ju.job_id = j.id AND u.status <> 'deleted'), '[]') AS units
    FROM installation_jobs j JOIN tenants t ON t.id = j.tenant_id
    LEFT JOIN users c ON c.tenant_id = j.tenant_id AND c.id = j.created_by
   WHERE j.tenant_id = $1 AND ${VISIBLE}`;
const ONE_SQL = `${SELECT} AND j.id = $4::uuid`;
const LIST_SQL = `${SELECT} AND (j.status = 'open' AND j.expires_at > now()) = $4
     AND ($5::uuid IS NULL OR (j.created_at, j.id) < (SELECT a.created_at, a.id FROM installation_jobs a WHERE a.tenant_id = $1 AND a.id = $5::uuid))
   ORDER BY j.created_at DESC, j.id DESC LIMIT $6`;
// Дуусах өдрийн төгсгөл, байгууллагын цагаар. Өнөөдрөөс MAX_DAYS хоногт багтахгүй бол мөргүй.
const EXPIRY_SQL = `SELECT (($2::date + 1)::timestamp AT TIME ZONE t.timezone) AS at FROM tenants t
   WHERE t.id = $1 AND $2::date - (now() AT TIME ZONE t.timezone)::date BETWEEN 0 AND ${String(MAX_DAYS)}`;
const INSERT_SQL = `INSERT INTO installation_jobs (tenant_id, installer_name, installer_login, note, new_unit_limit, expires_at, created_by, new_unit_group_id)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8::uuid) RETURNING id::text AS id`;
const UNITS_SQL = `INSERT INTO installation_job_units (tenant_id, job_id, unit_id)
  SELECT $1, $2::uuid, u.id FROM units u
   WHERE u.tenant_id = $1 AND u.id = ANY($3::uuid[]) AND u.status <> 'deleted' AND u.id IN (SELECT unit_id FROM app.visible_unit_ids($4))
  RETURNING 1`;
const LOCK_SQL = `SELECT status, installer_login AS login, expires_at > now() AS live FROM installation_jobs
   WHERE tenant_id = $1 AND id = $2::uuid FOR UPDATE`;
const REVOKE_SQL = `UPDATE installation_invites SET revoked_at = now()
   WHERE tenant_id = $1 AND job_id = $2::uuid AND revoked_at IS NULL`;
const INVITE_SQL = `INSERT INTO installation_invites (tenant_id, job_id, token_hash, reset_pin, expires_at, created_by)
  VALUES ($1, $2::uuid, $3, $4, now() + make_interval(hours => $5), $6) RETURNING expires_at`;
const RESETS_SQL = `SELECT count(*)::int AS n FROM installation_invites i
    JOIN installation_jobs j ON j.tenant_id = i.tenant_id AND j.id = i.job_id
   WHERE i.tenant_id = $1 AND j.installer_login = $2 AND i.reset_pin AND i.created_at > now() - interval '1 day'`;
const RESET_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('installer_reset:' || $1 || ':' || $2, 0))`;
const EXTEND_SQL = 'UPDATE installation_jobs SET expires_at = $3 WHERE tenant_id = $1 AND id = $2::uuid';
const CANCEL_SQL = `UPDATE installation_jobs SET status = 'cancelled', closed_at = now() WHERE tenant_id = $1 AND id = $2::uuid`;

const Day = z.iso.date({ error: 'expires_on: YYYY-MM-DD' });
const CreateBody = z
  .strictObject({
    installer_name: z.string().trim().min(1, { error: 'installer_name: суурилуулагчийн нэр' }).max(100),
    installer_phone: z.string().trim().min(1).max(40),
    unit_ids: z
      .array(z.uuid().transform((v) => v.toLowerCase()))
      .max(MAX_JOB_UNITS, { error: `unit_ids: нэг ажилд ${String(MAX_JOB_UNITS)} хүртэл машин` })
      .default([]),
    new_unit_limit: z.int().min(0).max(100).default(0),
    /** Шинэ машин орох бүлэг. Бүлгээр хязгаарлагдсан хэрэглэгчид заавал. */
    new_unit_group_id: z.uuid().transform((v) => v.toLowerCase()).nullish(),
    note: z.string().trim().max(1000).nullish(),
    expires_on: Day,
  })
  .refine((b) => b.unit_ids.length > 0 || b.new_unit_limit > 0, { error: 'Машин сонгох эсвэл шинэ машины тоо оруулна уу' });
const InviteBody = z.strictObject({ reset_pin: z.boolean().default(false) }).default({ reset_pin: false });
const PatchBody = z.strictObject({ expires_on: Day });
const ListQuery = z.object({
  status: z.enum(['open', 'closed']).default('open'),
  after: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

interface Row {
  id: string;
  status: 'open' | 'done' | 'cancelled';
  over: boolean;
  installer_name: string;
  installer_login: string;
  note: string | null;
  new_unit_limit: number;
  expires_at: Date;
  expires_on: string;
  linked: boolean;
  accepted_at: Date | null;
  detached_at: Date | null;
  closed_at: Date | null;
  created_at: Date;
  created_by: string | null;
  result_note: string | null;
  finished_units: number;
  invite_expires_at: Date | null;
  units: { id: string; name: string; plate_number: string | null }[];
}
export interface JobView {
  id: string;
  /** invited — холбоос хүлээгдэж байна; link_needed — хүчинтэй холбоосгүй, хүлээж аваагүй; accepted; expired; done; cancelled. */
  status: 'invited' | 'link_needed' | 'accepted' | 'expired' | 'done' | 'cancelled';
  installer_name: string;
  installer_phone: string;
  note: string | null;
  new_unit_limit: number;
  units: Row['units'];
  expires_at: string;
  /** Хүчинтэй сүүлийн өдөр, байгууллагын цагаар. */
  expires_on: string;
  accepted_at: string | null;
  /** Суурилуулагч PIN-ээ шинэчилсэн тул шинэ холбоос хэрэгтэй. */
  detached: boolean;
  invite_expires_at: string | null;
  closed_at: string | null;
  created_at: string;
  created_by: string | null;
  /** Суурилуулагчийн дуусгахдаа бичсэн тайлбар. */
  result_note: string | null;
  finished_units: number;
}
export interface JobInvite {
  token: string;
  expires_at: string;
}

function toView(r: Row): JobView {
  const status =
    r.status !== 'open' ? r.status : r.over ? 'expired' : r.linked ? 'accepted' : r.invite_expires_at ? 'invited' : 'link_needed';
  return {
    id: r.id,
    status,
    installer_name: r.installer_name,
    installer_phone: r.installer_login,
    note: r.note,
    new_unit_limit: r.new_unit_limit,
    units: r.units,
    expires_at: r.expires_at.toISOString(),
    expires_on: r.expires_on,
    accepted_at: r.linked ? (r.accepted_at?.toISOString() ?? null) : null,
    detached: r.detached_at !== null && !r.linked,
    invite_expires_at: r.status === 'open' && !r.over ? (r.invite_expires_at?.toISOString() ?? null) : null,
    closed_at: r.closed_at?.toISOString() ?? null,
    created_at: r.created_at.toISOString(),
    created_by: r.created_by,
    result_note: r.result_note,
    finished_units: r.finished_units,
  };
}

@Controller('v1/installation-jobs')
export class InstallationJobsController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal, @Query() query: unknown): Promise<{ data: JobView[]; next_after: string | null }> {
    needConfigure(p);
    const q = parse(ListQuery, query);
    const rows = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<Row>(LIST_SQL, [...scope(p), q.status === 'open', q.after ?? null, q.limit + 1]),
    );
    const page = rows.slice(0, q.limit);
    return { data: page.map(toView), next_after: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null };
  }

  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async create(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<{ job: JobView; invite: JobInvite }> {
    needConfigure(p);
    const b = parse(CreateBody, body);
    const login = loginFromPhone(b.installer_phone);
    if (!login) throw new BadRequestException('installer_phone: утасны дугаар буруу');
    const units = [...new Set(b.unit_ids)];
    const group = b.new_unit_limit > 0 ? (b.new_unit_group_id ?? null) : null;
    if (b.new_unit_limit > 0 && !group && p.unitAccess === 'groups') {
      throw new BadRequestException('Таны эрх бүлгээр хязгаарлагдсан тул шинэ машин орох бүлгийг сонгоно уу');
    }
    return this.db.withTenant(p.tenantId, async (tx) => {
      const until = await expiry(tx, p, b.expires_on);
      if (group) {
        await tx.query(TREE_LOCK_SQL, [p.tenantId]);
        const [ok] = await tx.query<{ n: number }>(GROUPS_OK_SQL, [p.tenantId, p.userId, [group], p.unitAccess === 'all']);
        if (ok?.n !== 1) throw new BadRequestException('new_unit_group_id: бүлэг олдсонгүй');
      }
      const [j] = await tx.query<{ id: string }>(INSERT_SQL, [p.tenantId, b.installer_name, login, b.note || null, b.new_unit_limit, until, p.userId, group]);
      if (!j) throw new Error('ажил үүссэнгүй');
      const added = await tx.query(UNITS_SQL, [p.tenantId, j.id, units, p.userId]);
      if (added.length !== units.length) throw new BadRequestException('unit_ids: машин олдсонгүй');
      const invite = await addInvite(tx, p, j.id, false);
      return { job: await one(tx, p, j.id), invite };
    });
  }

  @Get(':job_id')
  @Header('Cache-Control', 'no-store')
  async get(@CurrentPrincipal() p: Principal, @Param('job_id') raw: string): Promise<JobView> {
    needConfigure(p);
    const id = pathId(raw);
    return this.db.withTenant(p.tenantId, (tx) => one(tx, p, id));
  }

  /** Хугацаа сунгах. Дууссан хугацаатай ажлыг ч сэргээнэ. */
  @Patch(':job_id')
  @Header('Cache-Control', 'no-store')
  async extend(@CurrentPrincipal() p: Principal, @Param('job_id') raw: string, @Body() body: unknown): Promise<JobView> {
    needConfigure(p);
    const id = pathId(raw);
    const b = parse(PatchBody, body);
    return this.db.withTenant(p.tenantId, async (tx) => {
      await lockOpen(tx, p, id);
      await tx.query(EXTEND_SQL, [p.tenantId, id, await expiry(tx, p, b.expires_on)]);
      return one(tx, p, id);
    });
  }

  /** Шинэ холбоос: өмнөх нь хүчингүй. Хүлээн авсан ажил `reset_pin`-гүй бол хэвээр үлдэнэ. */
  @Post(':job_id/invite')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async invite(@CurrentPrincipal() p: Principal, @Param('job_id') raw: string, @Body() body: unknown): Promise<JobInvite> {
    needConfigure(p);
    const id = pathId(raw);
    const b = parse(InviteBody, body ?? undefined);
    return this.db.withTenant(p.tenantId, async (tx) => {
      const job = await lockOpen(tx, p, id);
      if (!job.live) throw new ConflictException('Ажлын хугацаа дууссан. Эхлээд сунгана уу');
      if (b.reset_pin) {
        await tx.query(RESET_LOCK_SQL, [p.tenantId, job.login]);
        const [r] = await tx.query<{ n: number }>(RESETS_SQL, [p.tenantId, job.login]);
        if ((r?.n ?? 0) >= RESETS_PER_DAY) {
          throw new HttpException(
            `Нэг хүний PIN-ийг хоногт ${String(RESETS_PER_DAY)} хүртэл удаа шинэчилнэ. Маргааш дахин оролдоно уу`,
            HttpStatus.TOO_MANY_REQUESTS,
          );
        }
      }
      await tx.query(REVOKE_SQL, [p.tenantId, id]);
      return addInvite(tx, p, id, b.reset_pin);
    });
  }

  @Post(':job_id/cancel')
  @HttpCode(204)
  async cancel(@CurrentPrincipal() p: Principal, @Param('job_id') raw: string): Promise<void> {
    needConfigure(p);
    const id = pathId(raw);
    await this.db.withTenant(p.tenantId, async (tx) => {
      await lockOpen(tx, p, id);
      await tx.query(CANCEL_SQL, [p.tenantId, id]);
      await tx.query(REVOKE_SQL, [p.tenantId, id]);
    });
  }
}

const scope = (p: Principal): [string, string, boolean] => [p.tenantId, p.userId, p.unitAccess === 'all'];

export async function one(tx: TenantTx, p: Principal, id: string): Promise<JobView> {
  const [r] = await tx.query<Row>(ONE_SQL, [...scope(p), id]);
  if (!r) throw new NotFoundException();
  return toView(r);
}

async function lockOpen(tx: TenantTx, p: Principal, id: string): Promise<{ login: string; live: boolean }> {
  await one(tx, p, id);
  const [r] = await tx.query<{ status: string; login: string; live: boolean }>(LOCK_SQL, [p.tenantId, id]);
  if (!r) throw new NotFoundException();
  if (r.status !== 'open') throw new ConflictException('Ажил хаагдсан');
  return r;
}

async function expiry(tx: TenantTx, p: Principal, day: string): Promise<Date> {
  const [r] = await tx.query<{ at: Date }>(EXPIRY_SQL, [p.tenantId, day]);
  if (!r) throw new BadRequestException(`expires_on: өнөөдрөөс ${String(MAX_DAYS)} хоногийн дотор`);
  return r.at;
}

async function addInvite(tx: TenantTx, p: Principal, job: string, reset: boolean): Promise<JobInvite> {
  const { token, hash } = newInvite(p.tenantId, 'ins');
  const [i] = await tx.query<{ expires_at: Date }>(INVITE_SQL, [p.tenantId, job, hash, reset, INVITE_TTL_H, p.userId]);
  if (!i) throw new Error('холбоос үүссэнгүй');
  return { token, expires_at: i.expires_at.toISOString() };
}
