// M01 «Мессежийн түүх»: төхөөрөмжөөс ирсэн бичлэг бүр (байршилгүй, хүчингүйг оролцуулан) түүхий параметртэй нь.
// Tenant/ACL/эрх нь `/track`-тай адил (`positions.view`, харагдахгүй машин 404). Пакетын hex — `/raw-packets`.
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Inject,
  Logger,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { recordExport } from '../audit/exports';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { ClickHouseClient, ClickHouseUnavailableError } from '../clickhouse/clickhouse-client';
import { historyError } from './history-error';
import { DatabaseService } from '../db/database.service';
import { BASELINE_SQL, type MessageNetwork, NETWORK_COLUMNS, networkModels, toNetwork, unitParams } from './network';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_WINDOW_MS = 31 * 24 * 3600 * 1000;
/** Төхөөрөмж санамсаргүй нэр үүсгэвэл хариу хязгааргүй өсөхгүй. */
const MAX_PARAM_NAMES = 500;

const Window = z.object({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
});
const MessagesQuery = Window.extend({
  order: z.enum(['asc', 'desc']).default('asc'),
  after: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(5000).default(200),
});

const SeriesQuery = Window.extend({
  name: z.string().min(1).max(128),
  points: z.coerce.number().int().min(10).max(2000).default(500),
});

// Cursor эрэмбээ агуулна: `asc`-ийн cursor-ыг `desc`-д өгвөл буруу хуудас биш, 400.
type Order = 'asc' | 'desc';
// Нэг мөчид өөр агуулгатай хэд хэдэн мессеж байж болно (ADR-0010) тул түлхүүр нь (device_time, dedupe_hash).
interface Position {
  ms: number;
  /** UInt64 — JS тоонд багтахгүй, текстээр. */
  hash: string;
}
const encodeCursor = (order: Order, p: Position): string =>
  Buffer.from(`m|${order}|${String(p.ms)}|${p.hash}`, 'utf8').toString('base64url');
function decodeCursor(cursor: string, order: Order): Position {
  const m = /^m\|(asc|desc)\|(\d{1,15})\|(\d{1,20})$/.exec(Buffer.from(cursor, 'base64url').toString('utf8'));
  const [, dir, ms, hash] = m ?? [];
  if (dir !== order || ms === undefined || hash === undefined || BigInt(hash) > 0xffff_ffff_ffff_ffffn) {
    throw new BadRequestException('after: буруу cursor');
  }
  return { ms: Number(ms), hash };
}

const VISIBLE_SQL = `
  SELECT u.ignition_sensor, u.name FROM app.visible_unit_ids($1) v JOIN units u ON u.id = v.unit_id
   WHERE v.unit_id = $2::uuid`;

// Тоог текстээр авна: Int64 нь JSON-ы тоонд нарийвчлалаа алдана, NaN/Inf JSON-д байхгүй (toParam).
// Ердийн хоцролт нь тоо (JOIN биш): сүүлийн мессежийг авахад бүх хугацааг уншихгүй, эрэмбээрээ зогсоно.
const SELECT = `WITH (SELECT ifNull(any(b), 0) FROM (${BASELINE_SQL})) AS b SELECT
    toUnixTimestamp64Milli(device_time) AS t, toString(dedupe_hash) AS h, packet_id AS pid, record_index AS ri,
    toUnixTimestamp64Milli(server_time) AS st,
    has_position AS has, latitude AS lat, longitude AS lon, altitude_m AS alt, speed_kmh AS spd, course_deg AS crs,
    satellites AS sats, hdop AS hd, valid AS ok, quality AS q, ignition AS ign, protocol AS proto,
    mapApply((k, v) -> (toString(k), toString(v)), params_float) AS pf,
    mapApply((k, v) -> (toString(k), toString(v)), params_int) AS pi,
    mapApply((k, v) -> (toString(k), v), params_str) AS ps,
    ${NETWORK_COLUMNS}
  FROM positions
 WHERE tenant_id = {tenant:UUID} AND unit_id = {unit:UUID}
   AND device_time >= fromUnixTimestamp64Milli({from:Int64}) AND device_time < fromUnixTimestamp64Milli({to:Int64})`;
// Дахин оролдлогын давхардал merge-ээс өмнө харагдаж болно — LIMIT 1 BY түлхүүр (шинэ мөр).
const ASC_SQL = `${SELECT}
   AND device_time >= fromUnixTimestamp64Milli({after:Int64})
   AND (device_time, dedupe_hash) > (fromUnixTimestamp64Milli({after:Int64}), {hash:UInt64})
 ORDER BY device_time ASC, dedupe_hash ASC, inserted_at DESC LIMIT 1 BY device_time, dedupe_hash LIMIT {limit:UInt32} FORMAT JSONEachRow`;
const DESC_SQL = `${SELECT}
   AND device_time <= fromUnixTimestamp64Milli({after:Int64})
   AND (device_time, dedupe_hash) < (fromUnixTimestamp64Milli({after:Int64}), {hash:UInt64})
 ORDER BY device_time DESC, dedupe_hash DESC, inserted_at DESC LIMIT 1 BY device_time, dedupe_hash LIMIT {limit:UInt32} FORMAT JSONEachRow`;

const PARAMS_SQL = `SELECT toString(name) AS n, uniqExact(device_time, dedupe_hash) AS c,
    max(mapContains(params_float, name) OR mapContains(params_int, name)) AS num
  FROM positions
  ARRAY JOIN arrayConcat(mapKeys(params_float), mapKeys(params_int), mapKeys(params_str)) AS name
 WHERE tenant_id = {tenant:UUID} AND unit_id = {unit:UUID}
   AND device_time >= fromUnixTimestamp64Milli({from:Int64}) AND device_time < fromUnixTimestamp64Milli({to:Int64})
 GROUP BY n ORDER BY n LIMIT {limit:UInt32} FORMAT JSONEachRow`;

// Хугацааг тэнцүү хэсэгт хувааж хэсэг бүрийн бага, их, сүүлийн утга: богино огцом өөрчлөлт графикт алдагдахгүй.
// NaN/Inf (мэдрэгчийн алдаа) орохгүй. Давхардсан мөр эдгээр утгыг өөрчлөхгүй.
const SERIES_SQL = `SELECT max(ms) AS t, min(v) AS lo, max(v) AS hi, argMax(v, (ms, dedupe_hash)) AS last
  FROM (
    SELECT toUnixTimestamp64Milli(device_time) AS ms, dedupe_hash,
           if(mapContains(params_float, {name:String}), params_float[{name:String}],
              toFloat64(params_int[{name:String}])) AS v
      FROM positions
     WHERE tenant_id = {tenant:UUID} AND unit_id = {unit:UUID}
       AND device_time >= fromUnixTimestamp64Milli({from:Int64}) AND device_time < fromUnixTimestamp64Milli({to:Int64})
       AND (mapContains(params_float, {name:String}) OR mapContains(params_int, {name:String}))
  )
 WHERE isFinite(v)
 GROUP BY intDiv(ms - {from:Int64}, {step:Int64}) ORDER BY t FORMAT JSONEachRow`;

const num = z.coerce.number();
const numOrNull = z.union([z.null(), z.coerce.number()]);
const flag = z.union([z.boolean(), z.number().transform((v) => v !== 0)]);
const strMap = z.record(z.string(), z.string());
const Row = z.object({
  t: num,
  h: z.string(),
  pid: z.string(),
  ri: num,
  st: num,
  has: flag,
  lat: num,
  lon: num,
  alt: numOrNull,
  spd: numOrNull,
  crs: numOrNull,
  sats: numOrNull,
  hd: numOrNull,
  ok: flag,
  q: z.string(),
  ign: z.union([z.null(), flag]),
  proto: z.string(),
  pf: strMap,
  pi: strMap,
  ps: strMap,
  net_op: num,
  net_gen: num,
  net_sig: num,
  net_late: flag,
});
type Row = z.infer<typeof Row>;
const ParamRow = z.object({ n: z.string(), c: num, num: flag });
const SeriesRow = z.object({ t: num, lo: num, hi: num, last: num });

type ParamValue = number | string;
export interface UnitMessage {
  packet_id: string;
  record_index: number;
  device_time: string;
  server_time: string;
  protocol: string;
  position: {
    lat: number;
    lon: number;
    altitude_m: number | null;
    speed_kmh: number | null;
    course_deg: number | null;
    satellites: number | null;
    hdop: number | null;
    valid: boolean;
  } | null;
  quality: string | null;
  ignition: boolean | null;
  /** true — сүлжээгүй байхад хадгалагдсан эсвэл ердийнхөөс 10 минутаас илүү хоцорсон (ADR-0036). */
  late: boolean;
  network: MessageNetwork;
  params: Record<string, ParamValue>;
}

/** JSON тоогоор алдагдалгүй илэрхийлэгдэхгүй (том Int64, NaN, Inf) бол текстээр. */
export function toParam(text: string, integer: boolean): ParamValue {
  const n = Number(text);
  return Number.isFinite(n) && (!integer || Number.isSafeInteger(n)) ? n : text;
}

const round1 = (v: number | null): number | null => (v === null ? null : Math.round(v * 10) / 10);

const toMessage = (r: Row, ignitionKnown: boolean): UnitMessage => ({
  packet_id: r.pid,
  record_index: r.ri,
  device_time: new Date(r.t).toISOString(),
  server_time: new Date(r.st).toISOString(),
  protocol: r.proto,
  position: r.has
    ? {
        lat: r.lat,
        lon: r.lon,
        altitude_m: round1(r.alt),
        speed_kmh: round1(r.spd),
        course_deg: r.crs === null ? null : Math.round(r.crs) % 360,
        // 255 — зарим төхөөрөмжийн «мэдэгдэхгүй» утга; түүхий параметр хэвээр.
        satellites: r.sats === 255 ? null : r.sats,
        hdop: round1(r.hd),
        valid: r.ok,
      }
    : null,
  quality: r.q || null,
  // Утас холбогдоогүй бол дүгнэсэн асаалт бодит биш (track-тай адил); түүхий утга нь `params`-д хэвээр.
  ignition: ignitionKnown ? r.ign : null,
  late: r.net_late,
  network: toNetwork(r),
  params: Object.fromEntries([
    ...Object.entries(r.pf).map(([k, v]) => [k, toParam(v, false)] as const),
    ...Object.entries(r.pi).map(([k, v]) => [k, toParam(v, true)] as const),
    ...Object.entries(r.ps),
  ]),
});

@Controller('v1/units/:unit_id/messages')
export class MessagesController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ClickHouseClient) private readonly ch: ClickHouseClient,
  ) {}

  private readonly log = new Logger(MessagesController.name);

  /** OpenAPI `listUnitMessages`. */
  @SupportView()
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') unitParam: string,
    @Query() query: unknown,
  ): Promise<{ unit_id: string; data: UnitMessage[]; next_cursor: string | null }> {
    const { unitId, q, from, to } = this.parse(p, unitParam, MessagesQuery, query);
    const after =
      q.after === undefined ? { ms: q.order === 'asc' ? from - 1 : to, hash: '0' } : decodeCursor(q.after, q.order);
    const [ignitionKnown, models] = await this.db.withTenant(p.tenantId, async (tx) => {
      const [unit] = await tx.query<{ ignition_sensor: string }>(VISIBLE_SQL, [p.userId, unitId]);
      if (unit === undefined) throw new NotFoundException();
      return [unit.ignition_sensor !== 'none', await networkModels(tx, [unitId], from, to)] as const;
    });
    const rows = await this.read(
      q.order === 'asc' ? ASC_SQL : DESC_SQL,
      {
        tenant: p.tenantId,
        unit: unitId,
        ...unitParams('units', [unitId]),
        ...models,
        from: String(from),
        to: String(to),
        after: String(after.ms),
        hash: after.hash,
        limit: String(q.limit + 1),
      },
      Row,
    );
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return {
      unit_id: unitId,
      data: page.map((r) => toMessage(r, ignitionKnown)),
      next_cursor: rows.length > q.limit && last !== undefined ? encodeCursor(q.order, { ms: last.t, hash: last.h }) : null,
    };
  }

  /** OpenAPI `listUnitMessageParams`: хугацаанд ирсэн параметрийн нэрс — CSV-ийн баганыг урьдчилан мэдэхэд. */
  @SupportView()
  @Get('params')
  @Header('Cache-Control', 'no-store')
  async params(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') unitParam: string,
    @Query() query: unknown,
  ): Promise<{ data: { name: string; count: number; numeric: boolean }[]; truncated: boolean }> {
    const { unitId, from, to } = this.parse(p, unitParam, Window, query);
    await this.ignitionKnown(p, unitId);
    const rows = await this.read(
      PARAMS_SQL,
      {
        tenant: p.tenantId,
        unit: unitId,
        from: String(from),
        to: String(to),
        limit: String(MAX_PARAM_NAMES + 1),
      },
      ParamRow,
    );
    return {
      data: rows.slice(0, MAX_PARAM_NAMES).map((r) => ({ name: r.n, count: r.c, numeric: r.num })),
      truncated: rows.length > MAX_PARAM_NAMES,
    };
  }

  /** OpenAPI `getUnitMessageSeries`: нэг тоон параметрийн график. Байхгүй нэр — хоосон цуваа. */
  @SupportView()
  @Get('series')
  @Header('Cache-Control', 'no-store')
  async series(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') unitParam: string,
    @Query() query: unknown,
  ): Promise<{ name: string; data: { time: string; min: number; max: number; last: number }[] }> {
    const { unitId, q, from, to } = this.parse(p, unitParam, SeriesQuery, query);
    await this.ignitionKnown(p, unitId);
    const rows = await this.read(
      SERIES_SQL,
      {
        tenant: p.tenantId,
        unit: unitId,
        from: String(from),
        to: String(to),
        name: q.name,
        step: String(Math.ceil((to - from) / q.points)),
      },
      SeriesRow,
    );
    return {
      name: q.name,
      data: rows.map((r) => ({ time: new Date(r.t).toISOString(), min: r.lo, max: r.hi, last: r.last })),
    };
  }

  /** OpenAPI `recordUnitMessageExport`: CSV-г хөтөч угсардаг тул татаж эхлэхдээ үйлдлийн бүртгэлд мэдэгдэнэ. */
  @Post('exports')
  @HttpCode(204)
  async exported(@CurrentPrincipal() p: Principal, @Param('unit_id') unitParam: string, @Body() body: unknown): Promise<void> {
    const { unitId, from, to } = this.parse(p, unitParam, Window, body);
    await this.db.withTenant(p.tenantId, async (tx) => {
      const [unit] = await tx.query<{ name: string }>(VISIBLE_SQL, [p.userId, unitId]);
      if (unit === undefined) throw new NotFoundException();
      await recordExport(tx, {
        type: 'unit_messages',
        id: unitId,
        name: unit.name,
        details: { format: 'csv', from_at: new Date(from).toISOString(), to_at: new Date(to).toISOString() },
      });
    });
  }

  private parse<T extends { from: string; to: string }>(
    p: Principal,
    unitParam: string,
    schema: z.ZodType<T>,
    query: unknown,
  ): { unitId: string; q: T; from: number; to: number } {
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
    const unitId = unitParam.toLowerCase();
    if (!UUID.test(unitId)) throw new BadRequestException('unit_id: UUID биш');
    const parsed = schema.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.path.join('.')).join(', '));
    const from = Date.parse(parsed.data.from);
    const to = Date.parse(parsed.data.to);
    if (!(from < to) || to - from > MAX_WINDOW_MS) throw new BadRequestException('from < to, цонх ≤ 31 хоног');
    return { unitId, q: parsed.data, from, to };
  }

  /** ACL: харагдахгүй, байхгүй, өөр tenant-ийн машин бүгд 404. */
  private async ignitionKnown(p: Principal, unitId: string): Promise<boolean> {
    const [unit] = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<{ ignition_sensor: string }>(VISIBLE_SQL, [p.userId, unitId]),
    );
    if (unit === undefined) throw new NotFoundException();
    return unit.ignition_sensor !== 'none';
  }

  private async read<T>(sql: string, params: Record<string, string>, row: z.ZodType<T>): Promise<T[]> {
    try {
      return await this.ch.query(sql, params, row);
    } catch (err) {
      if (!(err instanceof ClickHouseUnavailableError)) throw err;
      throw historyError(err, this.log);
    }
  }
}
