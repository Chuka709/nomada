import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  Logger,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { ClickHouseClient, ClickHouseUnavailableError, escapeParam } from '../clickhouse/clickhouse-client';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { acceptLanguage } from '../i18n/errors';
import { translator } from '../i18n/t';
import { type Preset, suggest } from './presets';
import { calibrate, type Calibration, Formula, MAX_SENSORS, MAX_SOURCES, SensorFields, type SensorKind, type Source, tidy } from './sensor';

// OpenAPI `listUnitSensors` … (M05, ADR-0025). Харах `positions.view`, засах `units.configure`; харагдахгүй машин 404.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_WINDOW_MS = 31 * 24 * 3600 * 1000;
/** Санал болгохдоо сүүлийн мессежээс хойш хэдэн өдөр үзэх. */
const LOOK_BACK_MS = 7 * 24 * 3600 * 1000;
const MAX_PARAMS = 500;

const Window = {
  from: z.iso.datetime({ offset: true, error: 'from: ISO 8601 цаг' }),
  to: z.iso.datetime({ offset: true, error: 'to: ISO 8601 цаг' }),
};
const Points = z.number().int().min(10).max(2000);
const SeriesQuery = z.object({ ...Window, points: z.coerce.number().pipe(Points).default(500) });
const PreviewBody = z.strictObject({
  ...Window,
  points: Points.default(500),
  ...Formula,
  only_ignition_on: Formula.only_ignition_on.default(false),
});
const CreateBody = z.strictObject({
  ...SensorFields,
  unit: SensorFields.unit.default(''),
  only_ignition_on: SensorFields.only_ignition_on.default(false),
  calibrations: SensorFields.calibrations.default([{ valid_from: null, valid_min: null, valid_max: null, table: [] }]),
  show: SensorFields.show.default(true),
  position: SensorFields.position.optional(),
});
const UpdateBody = z
  .strictObject(SensorFields)
  .partial()
  .refine((b) => Object.keys(b).length > 0, { error: 'Өөрчлөх талбар алга' });

interface Sensor {
  id: string;
  name: string;
  kind: SensorKind;
  unit: string;
  sources: Source[];
  only_ignition_on: boolean;
  calibrations: Calibration[];
  show: boolean;
  position: number;
}
type SensorRow = Sensor & { created_at: Date; updated_at: Date };
export type SensorView = Sensor & { created_at: string; updated_at: string };
export interface SeriesView {
  data: { time: string; min: number; max: number; last: number }[];
  /** Параметр ирсэн бичлэг, түүнээс хүрээ, асаалтаар хасагдсан нь. */
  records: number;
  excluded: number;
}
interface Seen {
  param: string;
  count: number;
  min: number;
  max: number;
  last: number;
}

const COLS = `id::text AS id, name, kind, unit, sources, only_ignition_on, calibrations, show, position, created_at, updated_at`;
const UNIT_SQL = `SELECT u.ignition_sensor FROM units u
   WHERE u.tenant_id = $1 AND u.id = $3::uuid AND u.status <> 'deleted' AND u.id IN (SELECT unit_id FROM app.visible_unit_ids($2))`;
// Зэрэг нэмэхэд тооны хязгаар, дараалал зөрөхгүй.
const LOCK_UNIT_SQL = `${UNIT_SQL} FOR NO KEY UPDATE OF u`;
const ZONE_SQL = 'SELECT timezone FROM tenants WHERE id = $1';
const LIST_SQL = `SELECT ${COLS} FROM unit_sensors WHERE tenant_id = $1 AND unit_id = $2::uuid ORDER BY position, created_at, id`;
const ONE_SQL = `SELECT ${COLS} FROM unit_sensors WHERE tenant_id = $1 AND unit_id = $2::uuid AND id = $3::uuid`;
const LOCK_SQL = `${ONE_SQL} FOR UPDATE`;
const COUNT_SQL = `SELECT count(*)::int AS n, least(coalesce(max(position) + 1, 0), 999)::int AS next
    FROM unit_sensors WHERE tenant_id = $1 AND unit_id = $2::uuid`;
const INSERT_SQL = `INSERT INTO unit_sensors (tenant_id, unit_id, name, kind, unit, sources, only_ignition_on, calibrations, show, position)
  VALUES ($1, $2::uuid, $3, $4, $5, $6::jsonb, $7, $8::jsonb, $9, $10) ON CONFLICT DO NOTHING RETURNING ${COLS}`;
const NAME_SQL = `SELECT 1 AS x FROM unit_sensors WHERE tenant_id = $1 AND unit_id = $2::uuid AND lower(name) = lower($3) AND id <> $4::uuid`;
const UPDATE_SQL = `UPDATE unit_sensors SET name = $4, kind = $5, unit = $6, sources = $7::jsonb, only_ignition_on = $8,
         calibrations = $9::jsonb, show = $10, position = $11
   WHERE tenant_id = $1 AND unit_id = $2::uuid AND id = $3::uuid RETURNING ${COLS}`;
const DELETE_SQL = 'DELETE FROM unit_sensors WHERE tenant_id = $1 AND unit_id = $2::uuid AND id = $3::uuid RETURNING id';

// Нэг параметр бутархай, бүхэл аль ч төрлөөр хадгалагдсан байж болно. Хоосон нэр (ашиглаагүй байр) хаана ч таарахгүй.
const SOURCE_EXPR = Array.from({ length: MAX_SOURCES }, (_, i) => {
  const n = `{n${String(i)}:String}`;
  const f = `{f${String(i)}:Float64}`;
  return `mapContains(params_float, ${n}), params_float[${n}] * ${f}, mapContains(params_int, ${n}), toFloat64(params_int[${n}]) * ${f}`;
}).join(',\n             ');
// Хугацааг тэнцүү хэсэгт хувааж, тохируулга солигдсон мөчөөр нэмж таслана. Хүснэгт нэг чиглэлтэй тул x-ийн бага, ихийг
// тохируулахад y-ийн бага, их гарна. Асаалт тодорхойгүй бол хасахгүй.
const SERIES_SQL = `SELECT maxIf(ms, ok) AS t, per, minIf(v, ok) AS lo, maxIf(v, ok) AS hi, argMaxIf(v, (ms, dedupe_hash), ok) AS last,
    count() AS n, countIf(ok) AS used
  FROM (
    SELECT ms, dedupe_hash, v, per, v >= {lo:Array(Float64)}[per + 1] AND v <= {hi:Array(Float64)}[per + 1]
             AND ({ign:UInt8} = 0 OR ifNull(ignition, true)) AS ok
      FROM (
        SELECT toUnixTimestamp64Milli(device_time) AS ms, dedupe_hash, ignition,
               arrayCount(b -> b <= ms, {starts:Array(Int64)}) AS per,
               multiIf(${SOURCE_EXPR}, nan) AS v
          FROM positions
         WHERE tenant_id = {tenant:UUID} AND unit_id = {unit:UUID}
           AND device_time >= fromUnixTimestamp64Milli({from:Int64}) AND device_time < fromUnixTimestamp64Milli({to:Int64})
         ORDER BY device_time, dedupe_hash, inserted_at DESC LIMIT 1 BY device_time, dedupe_hash
      )
     WHERE isFinite(v)
  )
 GROUP BY intDiv(ms - {from:Int64}, {step:Int64}) AS bucket, per ORDER BY bucket, per FORMAT JSONEachRow`;
const LAST_SQL = `SELECT toUnixTimestamp64Milli(device_time) AS t FROM positions
 WHERE tenant_id = {tenant:UUID} AND unit_id = {unit:UUID} AND device_time < now() + INTERVAL 1 DAY
 ORDER BY device_time DESC LIMIT 1 FORMAT JSONEachRow`;
const SEEN_SQL = `SELECT p.1 AS param, count() AS count, min(p.2) AS min, max(p.2) AS max, argMax(p.2, ms) AS last
  FROM (
    SELECT toUnixTimestamp64Milli(device_time) AS ms, arrayJoin(arrayConcat(
             arrayMap((k, v) -> (toString(k), v), mapKeys(params_float), mapValues(params_float)),
             arrayMap((k, v) -> (toString(k), toFloat64(v)), mapKeys(params_int), mapValues(params_int)))) AS p
      FROM positions
     WHERE tenant_id = {tenant:UUID} AND unit_id = {unit:UUID}
       AND device_time > fromUnixTimestamp64Milli({from:Int64}) AND device_time <= fromUnixTimestamp64Milli({to:Int64})
  )
 WHERE isFinite(p.2) GROUP BY param ORDER BY param LIMIT ${String(MAX_PARAMS)} FORMAT JSONEachRow`;

const n = z.coerce.number();
const SeriesRow = z.object({ t: n, per: n, lo: n, hi: n, last: n, n, used: n });
const LastRow = z.object({ t: n });
const SeenRow: z.ZodType<Seen> = z.object({ param: z.string(), count: n, min: n, max: n, last: n });

const view = (r: SensorRow): SensorView => ({
  ...r,
  created_at: r.created_at.toISOString(),
  updated_at: r.updated_at.toISOString(),
});

@Controller('v1/units/:unit_id/sensors')
export class SensorsController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ClickHouseClient) private readonly ch: ClickHouseClient,
  ) {}

  private readonly log = new Logger(SensorsController.name);

  /** OpenAPI `listUnitSensors`. */
  @SupportView()
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal, @Param('unit_id') unitParam: string): Promise<{ data: SensorView[]; timezone: string }> {
    const unitId = SensorsController.open(p, unitParam);
    return this.db.withTenant(p.tenantId, async (tx) => {
      await SensorsController.unit(tx, p, unitId);
      const rows = await tx.query<SensorRow>(LIST_SQL, [p.tenantId, unitId]);
      const [zone] = await tx.query<{ timezone: string }>(ZONE_SQL, [p.tenantId]);
      return { data: rows.map(view), timezone: zone?.timezone ?? 'UTC' };
    });
  }

  /** OpenAPI `createUnitSensor`. */
  @Post()
  async create(@CurrentPrincipal() p: Principal, @Param('unit_id') unitParam: string, @Body() body: unknown): Promise<SensorView> {
    const unitId = SensorsController.open(p, unitParam, true);
    const b = parse(CreateBody, body);
    return this.db.withTenant(p.tenantId, async (tx) => {
      await SensorsController.unit(tx, p, unitId, true);
      const [have] = await tx.query<{ n: number; next: number }>(COUNT_SQL, [p.tenantId, unitId]);
      if ((have?.n ?? 0) >= MAX_SENSORS) throw new ConflictException(`Нэг машинд ${String(MAX_SENSORS)} хүртэл мэдрэгч`);
      const [row] = await tx.query<SensorRow>(INSERT_SQL, [
        p.tenantId, unitId, b.name, b.kind, b.unit, JSON.stringify(b.sources), b.only_ignition_on,
        JSON.stringify(b.calibrations), b.show, b.position ?? have?.next ?? 0,
      ]);
      if (!row) throw duplicate(b.name);
      return view(row);
    });
  }

  /** OpenAPI `updateUnitSensor`: илгээсэн талбар л өөрчлөгдөнө; `calibrations`, `sources` бүхлээрээ солигдоно. */
  @Patch(':sensor_id')
  async update(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') unitParam: string,
    @Param('sensor_id') idParam: string,
    @Body() body: unknown,
  ): Promise<SensorView> {
    const unitId = SensorsController.open(p, unitParam, true);
    const id = uuid(idParam, 'sensor_id');
    const b = parse(UpdateBody, body);
    return this.db.withTenant(p.tenantId, async (tx) => {
      await SensorsController.unit(tx, p, unitId, true);
      const [old] = await tx.query<SensorRow>(LOCK_SQL, [p.tenantId, unitId, id]);
      if (!old) throw new NotFoundException();
      const s: Sensor = { ...old, ...(b as Partial<Sensor>) };
      // Машин түгжигдсэн тул шалгалт, бичилтийн хооронд ижил нэр орж ирэхгүй.
      const taken = await tx.query(NAME_SQL, [p.tenantId, unitId, s.name, id]);
      if (taken.length > 0) throw duplicate(s.name);
      const [row] = await tx.query<SensorRow>(UPDATE_SQL, [
        p.tenantId, unitId, id, s.name, s.kind, s.unit, JSON.stringify(s.sources), s.only_ignition_on,
        JSON.stringify(s.calibrations), s.show, s.position,
      ]);
      if (!row) throw new NotFoundException();
      return view(row);
    });
  }

  /** OpenAPI `deleteUnitSensor`: түүхий параметр хэвээр үлдэнэ. */
  @Delete(':sensor_id')
  @HttpCode(204)
  async remove(@CurrentPrincipal() p: Principal, @Param('unit_id') unitParam: string, @Param('sensor_id') idParam: string): Promise<void> {
    const unitId = SensorsController.open(p, unitParam, true);
    const id = uuid(idParam, 'sensor_id');
    await this.db.withTenant(p.tenantId, async (tx) => {
      await SensorsController.unit(tx, p, unitId);
      const gone = await tx.query(DELETE_SQL, [p.tenantId, unitId, id]);
      if (gone.length === 0) throw new NotFoundException();
    });
  }

  /** OpenAPI `suggestUnitSensors`: сүүлийн мессежээс хойш 7 хоногт бодитоор ирсэн параметр ба танигдсан мэдрэгч. */
  @SupportView()
  @Get('suggestions')
  @Header('Cache-Control', 'no-store')
  async suggestions(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') unitParam: string,
    @Headers('accept-language') accept: string | undefined,
  ): Promise<{ last_message_at: string | null; params: Seen[]; suggestions: Preset[] }> {
    const unitId = SensorsController.open(p, unitParam, true);
    await this.db.withTenant(p.tenantId, (tx) => SensorsController.unit(tx, p, unitId));
    const at = { tenant: p.tenantId, unit: unitId };
    const [last] = await this.read(LAST_SQL, at, LastRow);
    if (!last) return { last_message_at: null, params: [], suggestions: [] };
    const params = await this.read(SEEN_SQL, { ...at, from: String(last.t - LOOK_BACK_MS), to: String(last.t) }, SeenRow);
    return { last_message_at: new Date(last.t).toISOString(), params, suggestions: suggest(new Set(params.map((x) => x.param)), translator(acceptLanguage(accept))) };
  }

  /** OpenAPI `previewUnitSensor`: хадгалахаас өмнө бодит түүх дээр шалгана. */
  @Post('preview')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async preview(@CurrentPrincipal() p: Principal, @Param('unit_id') unitParam: string, @Body() body: unknown): Promise<SeriesView> {
    const unitId = SensorsController.open(p, unitParam, true);
    const b = parse(PreviewBody, body);
    const ignition = await this.db.withTenant(p.tenantId, (tx) => SensorsController.unit(tx, p, unitId));
    return this.series(p, unitId, b, b, ignition);
  }

  /** OpenAPI `getUnitSensorSeries`. */
  @SupportView()
  @Get(':sensor_id/series')
  @Header('Cache-Control', 'no-store')
  async saved(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') unitParam: string,
    @Param('sensor_id') idParam: string,
    @Query() query: unknown,
  ): Promise<SeriesView> {
    const unitId = SensorsController.open(p, unitParam);
    const id = uuid(idParam, 'sensor_id');
    const q = parse(SeriesQuery, query);
    const { sensor, ignition } = await this.db.withTenant(p.tenantId, async (tx) => {
      const known = await SensorsController.unit(tx, p, unitId);
      const [row] = await tx.query<SensorRow>(ONE_SQL, [p.tenantId, unitId, id]);
      if (!row) throw new NotFoundException();
      return { sensor: row, ignition: known };
    });
    return this.series(p, unitId, sensor, q, ignition);
  }

  private async series(
    p: Principal,
    unitId: string,
    s: Pick<Sensor, 'sources' | 'only_ignition_on' | 'calibrations'>,
    q: { from: string; to: string; points: number },
    ignitionKnown: boolean,
  ): Promise<SeriesView> {
    const from = Date.parse(q.from);
    const to = Date.parse(q.to);
    if (!(from < to) || to - from > MAX_WINDOW_MS) throw new BadRequestException('from < to, цонх ≤ 31 хоног');
    const slots = Array.from({ length: MAX_SOURCES }, (_, i) => s.sources[i] ?? { param: '', factor: 1 });
    const rows = await this.read(
      SERIES_SQL,
      {
        tenant: p.tenantId,
        unit: unitId,
        from: String(from),
        to: String(to),
        step: String(Math.ceil((to - from) / q.points)),
        // Асаалтын утасгүй машинд асаалт бодит биш: хасах үндэслэл болохгүй.
        ign: s.only_ignition_on && ignitionKnown ? '1' : '0',
        starts: `[${s.calibrations.flatMap((c) => (c.valid_from ? [String(Date.parse(c.valid_from))] : [])).join(',')}]`,
        lo: `[${s.calibrations.map((c) => String(c.valid_min ?? -Number.MAX_VALUE)).join(',')}]`,
        hi: `[${s.calibrations.map((c) => String(c.valid_max ?? Number.MAX_VALUE)).join(',')}]`,
        ...Object.fromEntries(slots.flatMap((x, i) => [[`n${String(i)}`, escapeParam(x.param)], [`f${String(i)}`, String(x.factor)]])),
      },
      SeriesRow,
    );
    const records = rows.reduce((sum, r) => sum + r.n, 0);
    return {
      records,
      excluded: records - rows.reduce((sum, r) => sum + r.used, 0),
      data: rows.filter((r) => r.used > 0).map((r) => {
        const table = s.calibrations[r.per]?.table ?? [];
        const [a, b] = [tidy(calibrate(table, r.lo)), tidy(calibrate(table, r.hi))];
        return { time: new Date(r.t).toISOString(), min: Math.min(a, b), max: Math.max(a, b), last: tidy(calibrate(table, r.last)) };
      }),
    };
  }

  private static open(p: Principal, unitParam: string, edit = false): string {
    if (!p.permissions.includes(edit ? 'units.configure' : 'positions.view')) throw new ForbiddenException();
    return uuid(unitParam, 'unit_id');
  }

  /** ACL: харагдахгүй, байхгүй, өөр байгууллагын машин бүгд 404. Буцаах нь: асаалтын утас холбоотой эсэх. */
  private static async unit(tx: TenantTx, p: Principal, unitId: string, lock = false): Promise<boolean> {
    const [u] = await tx.query<{ ignition_sensor: string }>(lock ? LOCK_UNIT_SQL : UNIT_SQL, [p.tenantId, p.userId, unitId]);
    if (!u) throw new NotFoundException();
    return u.ignition_sensor !== 'none';
  }

  private async read<T>(sql: string, params: Record<string, string>, row: z.ZodType<T>): Promise<T[]> {
    try {
      return await this.ch.query(sql, params, row);
    } catch (err) {
      if (!(err instanceof ClickHouseUnavailableError)) throw err;
      this.log.warn(`ClickHouse боломжгүй: ${(err.cause as Error | undefined)?.message ?? err.message}`);
      throw new ServiceUnavailableException();
    }
  }
}

const duplicate = (name: string): ConflictException => new ConflictException(`«${name}» нэртэй мэдрэгч энэ машинд бүртгэлтэй`);
function uuid(raw: string, name: string): string {
  const id = raw.toLowerCase();
  if (!UUID.test(id)) throw new BadRequestException(`${name}: UUID биш`);
  return id;
}
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException([...new Set(r.error.issues.map((i) => i.message))].join('; '));
  return r.data;
}
