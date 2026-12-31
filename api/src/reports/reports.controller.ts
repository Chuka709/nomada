import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, HttpCode, HttpException,
  Inject, NotFoundException, Param, Post, Query, ServiceUnavailableException, StreamableFile, UnprocessableEntityException,
} from '@nestjs/common';
import { z } from 'zod';
import { Uuid } from '../alerts/rule-schema';
import { recordExport } from '../audit/exports';
import { moduleOff, NeedsModule } from '../access/modules';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { MN, translator } from '../i18n/t';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { ObjectStorage, StorageUnavailableError } from '../storage/object-storage';
import { MAX_UNITS, Selection } from './order';
import { fileKey, PAGE_ROWS, pageKey, ReportResult, RowsSchema, type RunRef } from './result';
import { DEFS, type Row, TABLE_MODULE, TABLE_PERMISSION, TABLES } from './tables';
import { dayCount } from './zone';

// OpenAPI `createReportRun` … `getReportFile` (M03, ADR-0020). Эрх — `reports.view`; тайланг зөвхөн захиалсан хүн үзнэ.
// Тооцоог `reports` процесс хийнэ, энд зөвхөн дараалалд нэмж, бэлэн үр дүнг дамжуулна.

const MAX_DAYS = 93;
const MAX_OPEN = 20;

const CreateBody = Selection.extend({
  /** Хүний өгсөн нэр. Байхгүй бол вэб хүснэгтээс нь нэрлэнэ. */
  name: z.string().trim().min(1, { error: 'name: хоосон байна' }).max(100, { error: 'name: 100 тэмдэгтээс урт' }).optional(),
  from_date: z.iso.date({ error: 'from_date: YYYY-MM-DD' }),
  to_date: z.iso.date({ error: 'to_date: YYYY-MM-DD' }),
});
const FOUND_ZONES_SQL = 'SELECT count(*)::int AS n FROM geofences WHERE tenant_id = $1 AND id = ANY($2::uuid[])';

const UNITS_SQL = `WITH RECURSIVE g AS (
    SELECT id FROM unit_groups WHERE tenant_id = $1 AND id = ANY($4::uuid[])
    UNION
    SELECT c.id FROM unit_groups c JOIN g ON c.parent_id = g.id WHERE c.tenant_id = $1
  )
  SELECT u.id::text AS id, u.name
    FROM app.visible_unit_ids($2) v JOIN units u ON u.tenant_id = $1 AND u.id = v.unit_id
   WHERE $5::boolean OR u.id = ANY($3::uuid[]) OR EXISTS (
           SELECT 1 FROM unit_group_members m JOIN g ON g.id = m.group_id WHERE m.tenant_id = $1 AND m.unit_id = u.id)
   ORDER BY u.name, u.id LIMIT $6`;
const GROUPS_SQL = 'SELECT name FROM unit_groups WHERE tenant_id = $1 AND id = ANY($2::uuid[]) ORDER BY name';
const TZ_SQL = 'SELECT timezone FROM tenants WHERE id = $1';
const LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('report_runs:' || $1, 0))`;
// Хуваарийнх тооцогдохгүй: өглөөний олон хуваарь гараар захиалахыг хаахгүй.
const OPEN_SQL = `SELECT count(*)::int AS n FROM report_runs WHERE tenant_id = $1 AND status IN ('queued', 'running') AND schedule_id IS NULL`;
const COLS = `id::text AS id, schedule_name, tables, scope_label, cardinality(unit_ids) AS units_total, units_done, from_date::text AS from_date,
    to_date::text AS to_date, timezone, status, attempts, error, result, created_at, finished_at, expires_at, options->>'name' AS name,
    jsonb_build_object('scope', coalesce(options->'scope', CASE WHEN scope_label = 'Бүх машин' THEN '{"all": true}'::jsonb
        ELSE jsonb_build_object('unit_ids', unit_ids) END), 'speed_limit_kmh', options->'speed_limit_kmh',
        'idle_fuel_lph', options->'idle_fuel_lph', 'fuel_price', options->'fuel_price', 'geofence_ids', options->'geofence_ids') AS "order"`;
const INSERT_SQL = `INSERT INTO report_runs (tenant_id, created_by, tables, unit_ids, scope_label, from_date, to_date, timezone, options)
  VALUES ($1, $2, $3, $4::uuid[], $5, $6::date, $7::date, $8, $9::jsonb) RETURNING ${COLS}`;
const LIST_SQL = `SELECT ${COLS} FROM report_runs WHERE tenant_id = $1 AND created_by = $2 AND expires_at > now()
  ORDER BY created_at DESC, id LIMIT 50`;
const GET_SQL = `SELECT ${COLS} FROM report_runs WHERE tenant_id = $1 AND created_by = $2 AND id = $3::uuid AND expires_at > now()`;
// Захиалснаас хойш машин харах эрх нь хасагдсан бол бэлэн тайлан ч нээгдэхгүй. Устгасан машин хамаагүй: түүх нь хэвээр.
const REVOKED_SQL = `SELECT 1 FROM report_runs r CROSS JOIN LATERAL unnest(r.unit_ids) x (id)
    JOIN units u ON u.tenant_id = r.tenant_id AND u.id = x.id AND u.status <> 'deleted'
   WHERE r.tenant_id = $1 AND r.id = $3::uuid AND NOT EXISTS (
           SELECT 1 FROM app.visible_unit_ids($2) v WHERE v.unit_id = x.id) LIMIT 1`;
const CANCEL_SQL = `UPDATE report_runs SET status = 'cancelled', finished_at = now()
   WHERE tenant_id = $1 AND created_by = $2 AND id = $3::uuid AND status IN ('queued', 'running') RETURNING ${COLS}`;

/** Дахин гаргахад хэрэгтэй сонголт. Хуваарьт ба хуучин тайланд бүлэг нь хадгалагдаагүй: тухайн үеийн машинууд нь. */
const Order = z.object({
  scope: z.object({
    all: z.boolean().default(false),
    unit_ids: z.array(z.string()).default([]),
    group_ids: z.array(z.string()).default([]),
  }),
  speed_limit_kmh: z.number().nullish().transform((v) => v ?? 80),
  idle_fuel_lph: z.number().nullish().transform((v) => v ?? null),
  fuel_price: z.number().nullish().transform((v) => v ?? null),
  geofence_ids: z.array(z.string()).nullish().transform((v) => v ?? []),
});

interface RunRow {
  id: string;
  name: string | null;
  order: unknown;
  tables: string[];
  /** Хуваариар гарсан бол загварын нэр. */
  schedule_name: string | null;
  scope_label: string;
  units_total: number;
  units_done: number;
  from_date: string;
  to_date: string;
  timezone: string;
  status: string;
  attempts: number;
  error: string | null;
  result: unknown;
  created_at: Date;
  finished_at: Date | null;
  expires_at: Date;
}
export interface RunView extends Omit<RunRow, 'attempts' | 'order' | 'result' | 'created_at' | 'finished_at' | 'expires_at'> {
  order: z.infer<typeof Order>;
  result: ReportResult | null;
  created_at: string;
  finished_at: string | null;
  expires_at: string;
}
/** Эрхгүй хүнд газрын зураг, мэдрэгчийн утгыг өгөхгүй. */
const withMap = (r: ReportResult, p: Principal): ReportResult =>
  seesMap(p) ? r : { ...r, map: false, sensor_charts: [], sensor_charts_more: 0 };
const seesMap = (p: Principal): boolean => p.permissions.includes('positions.view');
const view = (r: RunRow, p: Principal): RunView => ({
  id: r.id,
  name: r.name,
  tables: r.tables,
  order: Order.parse(r.order),
  schedule_name: r.schedule_name,
  scope_label: r.scope_label,
  units_total: r.units_total,
  units_done: r.units_done,
  from_date: r.from_date,
  to_date: r.to_date,
  timezone: r.timezone,
  status: r.status,
  error: r.error,
  result: r.result === null ? null : withMap(ReportResult.parse(r.result), p),
  created_at: r.created_at.toISOString(),
  finished_at: r.finished_at?.toISOString() ?? null,
  expires_at: r.expires_at.toISOString(),
});

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}
const FileQuery = z.discriminatedUnion('format', [
  z.object({ format: z.literal('xlsx') }),
  z.object({ format: z.literal('pdf') }),
  z.object({ format: z.literal('csv'), table: z.enum(TABLES, { error: 'table: танигдаагүй хүснэгт' }) }),
]);
const FILE_TYPES = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
  csv: 'text/csv; charset=utf-8',
};
const PageQuery = z.object({ page: z.coerce.number().int().min(1).max(10_000).default(1) });

@NeedsModule('reports')
@Controller('v1/reports/runs')
export class ReportsController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ObjectStorage) private readonly storage: ObjectStorage,
  ) {}

  private static allow(p: Principal): void {
    if (!p.permissions.includes('reports.view')) throw new ForbiddenException();
  }
  private static allowTables(p: Principal, tables: readonly string[]): void {
    const off = tables.map((t) => TABLE_MODULE[t]).find((x) => x !== undefined && !p.modules.includes(x));
    if (off) throw moduleOff(off);
    const missing = tables.map((t) => TABLE_PERMISSION[t]).find((x) => x !== undefined && !p.permissions.includes(x));
    if (missing === undefined) return;
    throw new ForbiddenException(
      missing === 'orders.manage'
        ? 'Маршрутын хүснэгтэд захиалга харах эрх хэрэгтэй'
        : 'Геозонд очсон, үйл явдал, сүүлийн мэдээлэл, мэдрэгчийн хүснэгтэд байршил харах эрх хэрэгтэй',
    );
  }

  @Post()
  @HttpCode(202)
  async create(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<RunView> {
    ReportsController.allow(p);
    const b = parse(CreateBody, body);
    ReportsController.allowTables(p, b.tables);
    if (b.to_date < b.from_date) throw new BadRequestException('to_date нь from_date-ээс өмнө байна');
    if (dayCount(b.from_date, b.to_date) > MAX_DAYS) {
      throw new UnprocessableEntityException(`Нэг тайлан ${String(MAX_DAYS)} хоногоос урт байж болохгүй`);
    }
    return this.db.withTenant(p.tenantId, async (tx) => {
      const units = await tx.query<{ id: string; name: string }>(UNITS_SQL, [
        p.tenantId, p.userId, b.scope.unit_ids, b.scope.group_ids, b.scope.all, MAX_UNITS + 1,
      ]);
      if (units.length === 0) throw new UnprocessableEntityException('Сонголтод танд харагдах машин алга');
      if (units.length > MAX_UNITS) {
        throw new UnprocessableEntityException(`Нэг тайланд ${String(MAX_UNITS)}-аас олон машин орохгүй. Бүлгээр хувааж гаргана уу`);
      }
      const options = {
        ...(b.name === undefined ? {} : { name: b.name }),
        scope: b.scope,
        ...(b.tables.includes('speeding') || b.tables.includes('driver_score') ? { speed_limit_kmh: b.speed_limit_kmh } : {}),
        ...(b.tables.includes('engine_hours') && b.idle_fuel_lph !== null ? { idle_fuel_lph: b.idle_fuel_lph, fuel_price: b.fuel_price } : {}),
        ...(b.tables.includes('geofence_visits') ? { geofence_ids: b.geofence_ids } : {}),
      };
      if (options.geofence_ids?.length) {
        const [found] = await tx.query<{ n: number }>(FOUND_ZONES_SQL, [p.tenantId, options.geofence_ids]);
        if (found?.n !== options.geofence_ids.length) throw new UnprocessableEntityException('Сонгосон геозоны зарим нь олдсонгүй');
      }
      // Зэрэг ирсэн захиалга хязгаарыг давахгүй.
      await tx.query(LOCK_SQL, [p.tenantId]);
      const [open] = await tx.query<{ n: number }>(OPEN_SQL, [p.tenantId]);
      if ((open?.n ?? 0) >= MAX_OPEN) throw new HttpException('Танай байгууллагын тайлангийн дараалал дүүрсэн. Түр хүлээнэ үү', 429);
      const [tenant] = await tx.query<{ timezone: string }>(TZ_SQL, [p.tenantId]);
      const [row] = await tx.query<RunRow>(INSERT_SQL, [
        p.tenantId, p.userId, b.tables, units.map((u) => u.id), await this.label(tx, p, b.scope, units), b.from_date, b.to_date,
        tenant?.timezone, JSON.stringify(options),
      ]);
      if (!row) throw new Error('тайлан нэмэгдсэнгүй');
      return view(row, p);
    });
  }

  @SupportView()
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal): Promise<{ data: RunView[] }> {
    ReportsController.allow(p);
    const rows = await this.db.withTenant(p.tenantId, (tx) => tx.query<RunRow>(LIST_SQL, [p.tenantId, p.userId]));
    return { data: rows.map((r) => view(r, p)) };
  }

  @SupportView()
  @Get(':run_id')
  @Header('Cache-Control', 'no-store')
  async get(@CurrentPrincipal() p: Principal, @Param('run_id') raw: string): Promise<RunView> {
    ReportsController.allow(p);
    return view(await this.load(p, raw), p);
  }

  /** Дууссан тайланг цуцлахад 409. */
  @Post(':run_id/cancel')
  @HttpCode(200)
  async cancel(@CurrentPrincipal() p: Principal, @Param('run_id') raw: string): Promise<RunView> {
    ReportsController.allow(p);
    const run = await this.load(p, raw);
    const [row] = await this.db.withTenant(p.tenantId, (tx) => tx.query<RunRow>(CANCEL_SQL, [p.tenantId, p.userId, run.id]));
    if (!row) throw new ConflictException('Тайлан аль хэдийн дууссан');
    return view(row, p);
  }

  @SupportView()
  @Get(':run_id/tables/:table')
  @Header('Cache-Control', 'no-store')
  async table(
    @CurrentPrincipal() p: Principal,
    @Param('run_id') raw: string,
    @Param('table') table: string,
    @Query() query: unknown,
  ): Promise<{ page: number; pages: number; data: Row[] }> {
    ReportsController.allow(p);
    const { page } = parse(PageQuery, query);
    const run = await this.ready(p, raw);
    const t = run.result.tables.find((x) => x.key === table);
    if (!t) throw new NotFoundException();
    const pages = Math.max(1, Math.ceil(t.rows / PAGE_ROWS));
    if (page > pages) throw new NotFoundException();
    const body = await this.object(pageKey(run.ref, t.key, page));
    return { page, pages, data: RowsSchema.parse(JSON.parse(body.toString('utf8'))) };
  }

  /** Машинуудын замын тойм. Бүтэн зам харагддаг тул `/units/{id}/track`-тай ижил `positions.view` эрх. */
  @SupportView()
  @Get(':run_id/map')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Type', 'application/json; charset=utf-8')
  async map(@CurrentPrincipal() p: Principal, @Param('run_id') raw: string): Promise<StreamableFile> {
    ReportsController.allow(p);
    if (!seesMap(p)) throw new ForbiddenException('Байршил харах эрх хэрэгтэй');
    const run = await this.ready(p, raw);
    if (!run.result.map) throw new NotFoundException();
    return new StreamableFile(await this.object(fileKey(run.ref, 'map.json')), { type: 'application/json; charset=utf-8' });
  }

  @Get(':run_id/file')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async file(@CurrentPrincipal() p: Principal, @Param('run_id') raw: string, @Query() query: unknown): Promise<StreamableFile> {
    ReportsController.allow(p);
    const q = parse(FileQuery, query);
    const run = await this.ready(p, raw);
    const title = q.format === 'csv' ? run.result.tables.find((t) => t.key === q.table)?.title : (run.name ?? translator(run.result.language)('Тайлан#нэг'));
    if (title === undefined) throw new NotFoundException();
    const body = await this.object(fileKey(run.ref, q.format === 'csv' ? `${q.table}.csv` : `report.${q.format}`));
    await this.db.withTenant(p.tenantId, (tx) =>
      recordExport(tx, {
        type: 'report',
        id: run.id,
        name: run.scope_label,
        details: {
          format: q.format,
          ...(q.format === 'csv' ? { table: MN(DEFS[q.table].title) } : {}),
          from_date: run.from_date,
          to_date: run.to_date,
          units_total: run.units_total,
        },
      }),
    );
    const name = `${title} ${run.from_date} – ${run.to_date}.${q.format}`;
    return new StreamableFile(body, {
      type: FILE_TYPES[q.format],
      disposition: `attachment; filename="report.${q.format}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      length: body.length,
    });
  }

  private async load(p: Principal, raw: string): Promise<RunRow> {
    const id = Uuid.safeParse(raw);
    if (!id.success) throw new BadRequestException('run_id: UUID биш');
    return this.db.withTenant(p.tenantId, async (tx) => {
      const [row] = await tx.query<RunRow>(GET_SQL, [p.tenantId, p.userId, id.data]);
      if (!row) throw new NotFoundException();
      return row;
    });
  }

  /** Бэлэн тайлан, мөн машин бүрийг харах эрх хэвээр эсэх. */
  private async ready(p: Principal, raw: string): Promise<RunView & { result: ReportResult; ref: RunRef }> {
    const row = await this.load(p, raw);
    ReportsController.allowTables(p, row.tables);
    const run = view(row, p);
    if (run.result === null) throw new ConflictException('Тайлан бэлэн болоогүй байна');
    const revoked = await this.db.withTenant(p.tenantId, (tx) => tx.query(REVOKED_SQL, [p.tenantId, p.userId, run.id]));
    if (revoked.length > 0) throw new ForbiddenException('Энэ тайлангийн зарим машиныг харах эрх тань хасагдсан');
    return { ...run, result: run.result, ref: { tenant_id: p.tenantId, id: run.id, attempt: row.attempts } };
  }

  private async object(key: string): Promise<Buffer> {
    try {
      const body = await this.storage.get(key);
      if (!body) throw new NotFoundException();
      return body;
    } catch (err) {
      if (err instanceof StorageUnavailableError) throw new ServiceUnavailableException('Тайлангийн сан түр ажиллахгүй байна');
      throw err;
    }
  }

  private async label(
    tx: TenantTx,
    p: Principal,
    scope: { all: boolean; group_ids: string[]; unit_ids: string[] },
    units: readonly { id: string; name: string }[],
  ): Promise<string> {
    if (scope.all) return 'Бүх машин';
    const groups = scope.group_ids.length > 0 ? await tx.query<{ name: string }>(GROUPS_SQL, [p.tenantId, scope.group_ids]) : [];
    const picked = new Set(scope.unit_ids);
    const names = [...groups.map((g) => g.name), ...units.filter((u) => picked.has(u.id)).map((u) => u.name)];
    const more = names.length > 3 ? ` +${String(names.length - 3)}` : '';
    return `${names.slice(0, 3).join(', ').slice(0, 180)}${more}` || 'Машин';
  }
}
