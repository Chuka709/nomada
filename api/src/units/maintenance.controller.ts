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
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';

// Засвар үйлчилгээ (M06, ADR-0053): OpenAPI `listMaintenance` … `deleteMaintenanceRecord`. Эрх `units.configure`.
// Явцыг `app.maintenance_status` нэг газар тооцно: жагсаалт, и-мэйл, өглөөний мэдээ ижил. Машин нь харагдахгүй бол 404.

export const MAX_UNIT_PLANS = 50;
const MAX_UNITS = 500;

interface Row {
  id: string;
  unit: { id: string; name: string; plate_number: string | null; type: string; icon: string | null; color: string | null };
  name: string;
  every_km: number | null;
  every_hours: number | null;
  every_months: number | null;
  done_on: string;
  extra_km: number;
  extra_hours: number;
  note: string | null;
  state: 'ok' | 'soon' | 'overdue';
  used_km: number | null;
  used_hours: number | null;
  /** Явсан ч асаалтын мэдрэгч нь ашиглагдаагүй өдрүүд. */
  unknown_days: number;
  due_on: string | null;
  days_left: number | null;
  /** Гүйлт, мото цагийг хараахан тооцож дуусаагүй. */
  pending: boolean;
  created_at: Date;
  updated_at: Date;
}
export type MaintenancePlan = Omit<Row, 'created_at' | 'updated_at'> & { created_at: string; updated_at: string };
function view(row: Row & { sort?: string }): MaintenancePlan {
  const r = { ...row };
  delete r.sort; // зөвхөн хуудаслалтад
  return { ...r, created_at: r.created_at.toISOString(), updated_at: r.updated_at.toISOString() };
}
interface RecordRow {
  id: string;
  plan_id: string | null;
  unit_id: string;
  name: string;
  done_on: string;
  used_km: number | null;
  used_hours: number | null;
  cost: number | null;
  note: string | null;
  created_at: Date;
}
export type MaintenanceRecord = Omit<RecordRow, 'created_at'> & { created_at: string };

const TODAY = `(SELECT (now() AT TIME ZONE timezone)::date FROM tenants WHERE id = $1)`;
const VISIBLE = `plans AS (
    SELECT p.*, s.used_km, s.used_hours, s.unknown_days, s.due_on, s.days_left, s.state, s.pending,
           (CASE s.state WHEN 'overdue' THEN 2000000 WHEN 'soon' THEN 1000000 ELSE 0 END + least(s.progress, 999999))::numeric AS sort
      FROM maintenance_plans p
      JOIN app.visible_unit_ids($2) v ON v.unit_id = p.unit_id
      JOIN app.maintenance_status($1, ${TODAY}) s ON s.plan_id = p.id
     WHERE p.tenant_id = $1
  )`;
const COLS = `p.id::text AS id, p.name, p.every_km, p.every_hours, p.every_months, p.done_on::text AS done_on, p.extra_km, p.extra_hours, p.note,
    p.state, p.used_km, p.used_hours, p.unknown_days, p.due_on::text AS due_on, p.days_left, p.pending, p.created_at, p.updated_at, p.sort::text AS sort,
    jsonb_build_object('id', u.id, 'name', u.name, 'plate_number', u.plate_number, 'type', u.type, 'icon', u.icon, 'color', u.color) AS unit`;
const FROM = 'FROM plans p JOIN units u ON u.tenant_id = p.tenant_id AND u.id = p.unit_id';
const LIST_SQL = `WITH ${VISIBLE} SELECT ${COLS} ${FROM}
   WHERE ($3::uuid IS NULL OR p.unit_id = $3::uuid) AND ($4::text IS NULL OR p.state = $4)
     AND ($5::text IS NULL OR strpos(lower(replace(concat_ws(' ', u.name, u.plate_number, p.name), ' ', '')), $5) > 0)
     AND ($6::numeric IS NULL OR (p.sort, p.id) < ($6::numeric, $7::uuid))
   ORDER BY p.sort DESC, p.id DESC LIMIT $8`;
const GET_SQL = `WITH ${VISIBLE} SELECT ${COLS} ${FROM} WHERE p.id = $3::uuid`;
const SUMMARY_SQL = `WITH ${VISIBLE} SELECT count(*) FILTER (WHERE state = 'overdue')::int AS overdue,
         count(*) FILTER (WHERE state = 'soon')::int AS soon FROM plans`;

// Машины мөрийг id-гийн дарааллаар түгжинэ: зэрэг нэмэхэд хязгаар давахгүй, харилцан түгжихгүй.
const LOCK_UNITS_SQL = `SELECT u.name, (SELECT count(*)::int FROM maintenance_plans p WHERE p.tenant_id = u.tenant_id AND p.unit_id = u.id) AS n
    FROM units u JOIN app.visible_unit_ids($2) v ON v.unit_id = u.id
   WHERE u.tenant_id = $1 AND u.id = ANY ($3::uuid[]) ORDER BY u.id FOR NO KEY UPDATE OF u`;
const INSERT_SQL = `INSERT INTO maintenance_plans (tenant_id, unit_id, name, every_km, every_hours, every_months, done_on, extra_km, extra_hours, note)
  SELECT $1, x, $3, $4, $5, $6, $7::date, $8, $9, $10 FROM unnest($2::uuid[]) x
  ON CONFLICT DO NOTHING RETURNING 1`;
const LOCK_SQL = `SELECT p.unit_id::text AS unit_id, p.name, p.every_km, p.every_hours, p.every_months, p.done_on::text AS done_on, p.extra_km, p.extra_hours, p.note
    FROM maintenance_plans p JOIN app.visible_unit_ids($2) v ON v.unit_id = p.unit_id
   WHERE p.tenant_id = $1 AND p.id = $3::uuid FOR UPDATE OF p`;
const SAME_NAME_SQL = `SELECT 1 FROM maintenance_plans WHERE tenant_id = $1 AND unit_id = $2::uuid AND lower(name) = lower($3) AND id <> $4::uuid`;
const UPDATE_SQL = `UPDATE maintenance_plans SET name = $3, every_km = $4, every_hours = $5, every_months = $6, done_on = $7::date, extra_km = $8,
         extra_hours = $9, note = $10 WHERE tenant_id = $1 AND id = $2::uuid`;
const DELETE_SQL = 'DELETE FROM maintenance_plans WHERE tenant_id = $1 AND id = $2::uuid';
const TODAY_SQL = `SELECT ${TODAY}::text AS today`;

// Хийсэн өдрийг дуустал явсныг бичнэ.
const DONE_SQL = `INSERT INTO maintenance_records (tenant_id, unit_id, plan_id, name, done_on, used_km, used_hours, cost, note,
                                                   prev_done_on, prev_extra_km, prev_extra_hours)
  SELECT p.tenant_id, p.unit_id, p.id, p.name, $3::date, CASE WHEN NOT s.pending THEN s.used_km END,
         CASE WHEN NOT s.pending AND s.unknown_days = 0 THEN s.used_hours END, $4, $5, p.done_on, p.extra_km, p.extra_hours
    FROM maintenance_plans p JOIN app.maintenance_status($1, $3::date) s ON s.plan_id = p.id WHERE p.tenant_id = $1 AND p.id = $2::uuid`;
const RESTART_SQL = `UPDATE maintenance_plans SET done_on = $3::date, extra_km = 0, extra_hours = 0 WHERE tenant_id = $1 AND id = $2::uuid`;
const RECORDS_SQL = `SELECT r.id::text AS id, r.plan_id::text AS plan_id, r.unit_id::text AS unit_id, r.name, r.done_on::text AS done_on, r.used_km,
         r.used_hours, r.cost, r.note, r.created_at
    FROM maintenance_records r JOIN app.visible_unit_ids($2) v ON v.unit_id = r.unit_id
   WHERE r.tenant_id = $1 AND r.unit_id = $3::uuid AND ($4::date IS NULL OR (r.done_on, r.id) < ($4::date, $5::uuid))
   ORDER BY r.done_on DESC, r.id DESC LIMIT $6`;
const RECORD_PLAN_SQL = `SELECT r.plan_id::text AS plan_id FROM maintenance_records r JOIN app.visible_unit_ids($2) v ON v.unit_id = r.unit_id
   WHERE r.tenant_id = $1 AND r.id = $3::uuid`;
// Сүүлийн тэмдэглэл бөгөөд хийсэн өдрийг дараа нь гараар засаагүй бол өмнөх тооцоог сэргээнэ.
const UNDO_SQL = `UPDATE maintenance_plans p SET done_on = r.prev_done_on, extra_km = r.prev_extra_km, extra_hours = r.prev_extra_hours
    FROM maintenance_records r
   WHERE r.tenant_id = $1 AND r.id = $2::uuid AND p.tenant_id = r.tenant_id AND p.id = r.plan_id AND p.done_on = r.done_on`;
const DELETE_RECORD_SQL = 'DELETE FROM maintenance_records WHERE tenant_id = $1 AND id = $2::uuid RETURNING 1';

const note = z.preprocess(
  (v) => (typeof v === 'string' ? v.trim() || null : v),
  z.string('note: текст биш').max(1000, 'note: 1000 тэмдэгтээс урт').nullable(),
);
const day = (name: string) =>
  z.iso.date(`${name}: YYYY-MM-DD биш`).refine((d) => d >= '1990-01-01' && d < '2200-01-01', `${name}: 1990–2199 он`);
const every = (name: string, max: number) => {
  const text = `${name}: 1–${String(max)} хүртэлх бүхэл тоо`;
  return z.int(text).min(1, text).max(max, text).nullable();
};
const extra = (name: string, max: number) => {
  const text = `${name}: 0–${String(max)} хүртэлх бүхэл тоо`;
  return z.int(text).min(0, text).max(max, text);
};
const Fields = z.strictObject({
  name: z.string('name: нэр оруулна уу').trim().min(1, 'name: нэр оруулна уу').max(100, 'name: 100 тэмдэгтээс урт'),
  every_km: every('every_km', 1_000_000).default(null),
  every_hours: every('every_hours', 100_000).default(null),
  every_months: every('every_months', 120).default(null),
  done_on: day('done_on'),
  extra_km: extra('extra_km', 1_000_000).default(0),
  extra_hours: extra('extra_hours', 100_000).default(0),
  note: note.default(null),
});
type Fields = z.infer<typeof Fields>;
const Create = Fields.extend({
  unit_ids: z.array(z.uuid('unit_ids: UUID биш'), 'unit_ids: жагсаалт биш').min(1, 'unit_ids: 1–500 машин').max(MAX_UNITS, 'unit_ids: 1–500 машин')
    .transform((ids) => [...new Set(ids.map((x) => x.toLowerCase()))]),
});
const Done = z.strictObject({
  done_on: day('done_on'),
  cost: z.int('cost: 0–2000000000 хүртэлх бүхэл тоо').min(0, 'cost: 0–2000000000 хүртэлх бүхэл тоо')
    .max(2_000_000_000, 'cost: 0–2000000000 хүртэлх бүхэл тоо').nullable().default(null),
  note: note.default(null),
});
const Page = {
  after: z.string().max(200, 'after: буруу cursor').optional(),
  limit: z.coerce.number('limit: тоо биш').int('limit: бүхэл тоо биш').min(1, 'limit: 1–200').max(200, 'limit: 1–200').default(50),
};
const ListQuery = z.object({
  unit_id: z.uuid('unit_id: UUID биш').optional(),
  state: z.enum(['ok', 'soon', 'overdue'], 'state: үл мэдэгдэх төлөв').optional(),
  q: z.string().trim().max(100, 'q: 100 тэмдэгтээс урт').optional(),
  ...Page,
});
const RecordsQuery = z.object({ unit_id: z.uuid('unit_id: UUID биш'), ...Page });

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}
function checked(f: Fields): Fields {
  if (f.every_km === null && f.every_hours === null && f.every_months === null) {
    throw new BadRequestException('Гүйлт, мото цаг, хугацааны аль нэг давтамжийг оруулна уу');
  }
  return f;
}
const values = (f: Fields): unknown[] => [f.name, f.every_km, f.every_hours, f.every_months, f.done_on, f.extra_km, f.extra_hours, f.note];

const Id = z.uuid();
function id(raw: string): string {
  const r = Id.safeParse(raw);
  if (!r.success) throw new NotFoundException();
  return r.data.toLowerCase();
}
function decode(cursor: string | undefined, first: RegExp): { key: string; id: string } | null {
  if (cursor === undefined) return null;
  const [key, last, ...rest] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (rest.length > 0 || !key || !last || !first.test(key) || !Id.safeParse(last).success) throw new BadRequestException('after: буруу cursor');
  return { key, id: last };
}
const encode = (key: string, last: string): string => Buffer.from(`${key}|${last}`, 'utf8').toString('base64url');
const need = (p: Principal): void => {
  if (!p.permissions.includes('units.configure')) throw new ForbiddenException();
};

@Controller('v1')
export class MaintenanceController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  /** Хэтэрсэн, дөхсөн нь эхэндээ. */
  @SupportView()
  @Get('maintenance')
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal, @Query() query: unknown): Promise<{ data: MaintenancePlan[]; next_cursor: string | null }> {
    need(p);
    const q = parse(ListQuery, query);
    const after = decode(q.after, /^\d{1,7}(\.\d{1,10})?$/);
    const rows = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<Row & { sort: string }>(LIST_SQL, [
        p.tenantId, p.userId, q.unit_id ?? null, q.state ?? null, q.q ? q.q.toLowerCase().replaceAll(' ', '') : null,
        after?.key ?? null, after?.id ?? null, q.limit + 1,
      ]),
    );
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return { data: page.map(view), next_cursor: rows.length > q.limit && last ? encode(last.sort, last.id) : null };
  }

  @SupportView()
  @Get('maintenance/summary')
  @Header('Cache-Control', 'no-store')
  async summary(@CurrentPrincipal() p: Principal): Promise<{ overdue: number; soon: number }> {
    need(p);
    const [r] = await this.db.withTenant(p.tenantId, (tx) => tx.query<{ overdue: number; soon: number }>(SUMMARY_SQL, [p.tenantId, p.userId]));
    return r ?? { overdue: 0, soon: 0 };
  }

  /** Олон машинд нэг дор. Ижил нэртэй нь бий машиныг алгасаж, тоог нь буцаана. */
  @Post('maintenance')
  @HttpCode(201)
  async create(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<{ created: number; skipped: number }> {
    need(p);
    const { unit_ids: units, ...rest } = parse(Create, body);
    const f = checked(rest);
    return this.db.withTenant(p.tenantId, async (tx) => {
      await this.notFuture(tx, p, f.done_on);
      const found = await tx.query<{ name: string; n: number }>(LOCK_UNITS_SQL, [p.tenantId, p.userId, units]);
      if (found.length !== units.length) throw new NotFoundException();
      const full = found.find((u) => u.n >= MAX_UNIT_PLANS);
      if (full) throw new ConflictException(`${full.name}: нэг машинд ${String(MAX_UNIT_PLANS)}-аас олон төлөвлөгөө болохгүй`);
      const created = (await tx.query(INSERT_SQL, [p.tenantId, units, ...values(f)])).length;
      return { created, skipped: units.length - created };
    });
  }

  @Patch('maintenance/:plan_id')
  async update(@CurrentPrincipal() p: Principal, @Param('plan_id') raw: string, @Body() body: unknown): Promise<MaintenancePlan> {
    need(p);
    const plan = id(raw);
    // Илгээгээгүй талбарыг хөндөхгүй: `default()` энд үйлчлэхгүй.
    const sent = new Set(typeof body === 'object' && body !== null ? Object.keys(body) : []);
    const patch = Object.fromEntries(Object.entries(parse(Fields.partial(), body)).filter(([k, v]) => sent.has(k) && v !== undefined));
    return this.db.withTenant(p.tenantId, async (tx) => {
      const { unit_id: unit, ...old } = await this.lock(tx, p, plan);
      const f = checked({ ...old, ...patch });
      if (f.done_on !== old.done_on) await this.notFuture(tx, p, f.done_on);
      if ((await tx.query(SAME_NAME_SQL, [p.tenantId, unit, f.name, plan])).length > 0) {
        throw new ConflictException('Энэ машинд ижил нэртэй төлөвлөгөө бий');
      }
      await tx.query(UPDATE_SQL, [p.tenantId, plan, ...values(f)]);
      return this.read(tx, p, plan);
    });
  }

  @Delete('maintenance/:plan_id')
  @HttpCode(204)
  async remove(@CurrentPrincipal() p: Principal, @Param('plan_id') raw: string): Promise<void> {
    need(p);
    const plan = id(raw);
    await this.db.withTenant(p.tenantId, async (tx) => {
      await this.lock(tx, p, plan);
      await tx.query(DELETE_SQL, [p.tenantId, plan]);
    });
  }

  /** Хийснийг түүхэнд бичиж, тооцоог шинээр эхлүүлнэ. */
  @Post('maintenance/:plan_id/done')
  @HttpCode(200)
  async done(@CurrentPrincipal() p: Principal, @Param('plan_id') raw: string, @Body() body: unknown): Promise<MaintenancePlan> {
    need(p);
    const plan = id(raw);
    const f = parse(Done, body);
    return this.db.withTenant(p.tenantId, async (tx) => {
      const old = await this.lock(tx, p, plan);
      await this.notFuture(tx, p, f.done_on);
      // Хоёр дарсан, өөр хүн түрүүлж тэмдэглэсэн үед давхар бичихгүй.
      if (f.done_on <= old.done_on) throw new ConflictException(`Сүүлд ${old.done_on}-нд хийсэн гэж бүртгэлтэй. Түүнээс хойших өдөр сонгоно уу`);
      await tx.query(DONE_SQL, [p.tenantId, plan, f.done_on, f.cost, f.note]);
      await tx.query(RESTART_SQL, [p.tenantId, plan, f.done_on]);
      return this.read(tx, p, plan);
    });
  }

  @SupportView()
  @Get('maintenance-records')
  @Header('Cache-Control', 'no-store')
  async records(@CurrentPrincipal() p: Principal, @Query() query: unknown): Promise<{ data: MaintenanceRecord[]; next_cursor: string | null }> {
    need(p);
    const q = parse(RecordsQuery, query);
    const after = decode(q.after, /^\d{4}-\d{2}-\d{2}$/);
    const rows = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<RecordRow>(RECORDS_SQL, [p.tenantId, p.userId, q.unit_id, after?.key ?? null, after?.id ?? null, q.limit + 1]),
    );
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return {
      data: page.map((r) => ({ ...r, created_at: r.created_at.toISOString() })),
      next_cursor: rows.length > q.limit && last ? encode(last.done_on, last.id) : null,
    };
  }

  /** Андуурч тэмдэглэснийг буцаана: сүүлийнх нь бол өмнөх тооцоо сэргэнэ. */
  @Delete('maintenance-records/:record_id')
  @HttpCode(204)
  async removeRecord(@CurrentPrincipal() p: Principal, @Param('record_id') raw: string): Promise<void> {
    need(p);
    const record = id(raw);
    await this.db.withTenant(p.tenantId, async (tx) => {
      const [r] = await tx.query<{ plan_id: string | null }>(RECORD_PLAN_SQL, [p.tenantId, p.userId, record]);
      if (!r) throw new NotFoundException();
      if (r.plan_id) {
        await this.lock(tx, p, r.plan_id);
        await tx.query(UNDO_SQL, [p.tenantId, record]);
      }
      if ((await tx.query(DELETE_RECORD_SQL, [p.tenantId, record])).length === 0) throw new NotFoundException();
    });
  }

  private async notFuture(tx: TenantTx, p: Principal, on: string): Promise<void> {
    const [r] = await tx.query<{ today: string }>(TODAY_SQL, [p.tenantId]);
    if (r && on > r.today) throw new BadRequestException('done_on: ирээдүйн өдөр байна');
  }

  private async lock(tx: TenantTx, p: Principal, plan: string): Promise<Fields & { unit_id: string }> {
    const [r] = await tx.query<Fields & { unit_id: string }>(LOCK_SQL, [p.tenantId, p.userId, plan]);
    if (!r) throw new NotFoundException();
    return r;
  }

  private async read(tx: TenantTx, p: Principal, plan: string): Promise<MaintenancePlan> {
    const [r] = await tx.query<Row>(GET_SQL, [p.tenantId, p.userId, plan]);
    if (!r) throw new Error('төлөвлөгөө хэрэглэгчид харагдсангүй');
    return view(r);
  }
}
