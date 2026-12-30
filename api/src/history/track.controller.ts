// M01 «Трек»: нэг машины явсан зам — ClickHouse `positions`, хугацаагаар өсөхөөр, cursor-оор хуудаслана.
// Tenant нь token-оос, машин нь ACL-ийн ганц тодорхойлолтоор (app.visible_unit_ids) — харах эрхгүй, өөр tenant-ийн,
// байхгүй машин бүгд 404. Эрх — `positions.view` (газрын зураг харах эрхтэй хүн зам ч харна).
import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Inject,
  Logger,
  NotFoundException,
  Param,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import { z } from 'zod';
import { AllowApiKey } from '../auth/api-key';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { ClickHouseClient, ClickHouseUnavailableError } from '../clickhouse/clickhouse-client';
import { historyError } from './history-error';
import { DatabaseService } from '../db/database.service';
import { MapMatcher, MapMatcherUnavailableError } from '../routing/map-matcher';
import { matchTrack } from './matched-track';
import { simplifyIndexes } from './track';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_WINDOW_MS = 31 * 24 * 3600 * 1000;

const TrackQuery = z.object({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  simplify: z.coerce.number().min(0).max(500).default(0),
  include_invalid: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  after: z.string().max(512).optional(),
  // Трек урт (сард ≈ 250k цэг) тул бусад жагсаалтаас том хуудас.
  limit: z.coerce.number().int().min(1).max(10_000).default(2000),
});

// Нэг хуудсыг VALHALLA_TIMEOUT_MS дотор тааруулах хэмжээ (1000 цэг ≈ 0.3–0.8 с, ADR-0018).
const MatchedQuery = TrackQuery.pick({ from: true, to: true, after: true }).extend({
  limit: z.coerce.number().int().min(100).max(2000).default(2000),
});

// Cursor: сүүлийн цэгийн device_time (мс). ReplacingMergeTree-ийн түлхүүр (tenant, unit, device_time) тул
// нэг мөчид нэг цэг.
const encodeCursor = (ms: number): string => Buffer.from(`t|${String(ms)}`, 'utf8').toString('base64url');
function decodeCursor(cursor: string): number {
  const [tag, ms] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const n = Number(ms);
  if (tag !== 't' || !Number.isSafeInteger(n) || n < 0) throw new BadRequestException('after: буруу cursor');
  return n;
}

// ACL + асаалтын мэдрэгч: утас холбогдоогүй (`ignition_sensor = 'none'`) бол төхөөрөмжийн `ign` бодит биш —
// төлөвийн API-тай адил буцаахгүй (зогсолтын тооцоог төөрөгдүүлнэ).
const VISIBLE_SQL = `
  SELECT u.ignition_sensor, u.stop_min_minutes, u.stop_speed_kmh FROM app.visible_unit_ids($1) v JOIN units u ON u.id = v.unit_id
   WHERE v.unit_id = $2::uuid`;

interface VisibleUnit {
  ignition_sensor: string;
  stop_min_minutes: number;
  stop_speed_kmh: number;
}

// Sink-ийн дахин оролдлогын давхардал merge-ээс өмнө харагдаж болно — LIMIT 1 BY device_time (шинэ мөр).
// Алиас нь баганын нэрээс өөр: ClickHouse-д алиас багана сүүдэрлэж, WHERE-ийг эвдэнэ.
const PAGE_SQL = `SELECT
    toUnixTimestamp64Milli(device_time) AS t,
    toUnixTimestamp64Milli(server_time) AS st,
    latitude AS lat, longitude AS lon, altitude_m AS alt, speed_kmh AS spd, course_deg AS crs,
    satellites AS sats, hdop AS hd, valid AS ok, ignition AS ign
  FROM positions
 WHERE tenant_id = {tenant:UUID} AND unit_id = {unit:UUID} AND has_position
   AND device_time >= fromUnixTimestamp64Milli({from:Int64}) AND device_time < fromUnixTimestamp64Milli({to:Int64})
   AND device_time > fromUnixTimestamp64Milli({after:Int64})
   AND (valid OR {invalid:Bool})
 ORDER BY device_time ASC, inserted_at DESC
 LIMIT 1 BY device_time
 LIMIT {limit:UInt32}
 FORMAT JSONEachRow`;

const num = z.coerce.number();
const numOrNull = z.union([z.null(), z.coerce.number()]);
const flag = z.union([z.boolean(), z.number().transform((v) => v !== 0)]);
const Row = z.object({
  t: num,
  st: num,
  lat: num,
  lon: num,
  alt: numOrNull,
  spd: numOrNull,
  crs: numOrNull,
  sats: numOrNull,
  hd: numOrNull,
  ok: flag,
  ign: z.union([z.null(), flag]),
});
type Row = z.infer<typeof Row>;

export interface TrackPoint {
  device_time: string;
  server_time: string;
  position: {
    lat: number;
    lon: number;
    altitude_m: number | null;
    speed_kmh: number | null;
    course_deg: number | null;
    satellites: number | null;
    hdop: number | null;
    valid: boolean;
  };
  ignition: boolean | null;
}

export interface MatchedPiece {
  matched: boolean;
  coordinates: [lon: number, lat: number][];
  points: { device_time: string; index: number }[];
}

const round1 = (v: number | null): number | null => (v === null ? null : Math.round(v * 10) / 10);

const toPoint = (r: Row, ignitionKnown: boolean): TrackPoint => ({
  device_time: new Date(r.t).toISOString(),
  server_time: new Date(r.st).toISOString(),
  position: {
    lat: r.lat,
    lon: r.lon,
    altitude_m: round1(r.alt),
    speed_kmh: round1(r.spd),
    course_deg: r.crs === null ? null : Math.round(r.crs) % 360,
    satellites: r.sats,
    hdop: round1(r.hd),
    valid: r.ok,
  },
  ignition: ignitionKnown ? r.ign : null,
});

@Controller('v1/units/:unit_id/track')
export class TrackController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ClickHouseClient) private readonly ch: ClickHouseClient,
    @Inject(MapMatcher) private readonly matcher: MapMatcher,
  ) {}

  private readonly log = new Logger(TrackController.name);

  /** OpenAPI `getUnitTrack`: `device_time`-аар өсөхөөр. */
  @SupportView()
  @Get()
  @AllowApiKey('tracks:read', { kind: 'tracks', units: (b) => [(b as { unit_id: string }).unit_id] })
  @Header('Cache-Control', 'no-store')
  async get(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') unitParam: string,
    @Query() query: unknown,
  ): Promise<{
    unit_id: string;
    data: TrackPoint[];
    next_cursor: string | null;
    stop_rule: { min_minutes: number; speed_kmh: number };
  }> {
    const { unitId, q, rows, ignitionKnown, unit } = await this.#read(p, unitParam, query, TrackQuery);
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    // Хялбарчлал хуудас бүрт: хуудасны эхний/сүүлийн цэг үргэлж үлдэнэ — хуудаснуудын зам тасрахгүй.
    const keep = simplifyIndexes(page, q.simplify);
    return {
      unit_id: unitId,
      data: keep.flatMap((i) => {
        const r = page[i];
        return r === undefined ? [] : [toPoint(r, ignitionKnown)];
      }),
      next_cursor: rows.length > q.limit && last !== undefined ? encodeCursor(last.t) : null,
      stop_rule: { min_minutes: unit.stop_min_minutes, speed_kmh: unit.stop_speed_kmh },
    };
  }

  /** OpenAPI `getUnitMatchedTrack` (ADR-0018): зам дээр тааруулсан зураас, таараагүй хэсэг GPS-ээр. Хадгалахгүй. */
  @SupportView()
  @Get('matched')
  @Header('Cache-Control', 'no-store')
  async matched(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') unitParam: string,
    @Query() query: unknown,
  ): Promise<{ unit_id: string; data: MatchedPiece[]; next_cursor: string | null }> {
    const { unitId, q, rows } = await this.#read(p, unitParam, query, MatchedQuery);
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    const signal = this.matcher.deadline();
    try {
      const pieces = await matchTrack(page, (points) => this.matcher.match(points, signal));
      return {
        unit_id: unitId,
        data: pieces.map((x) => ({
          matched: x.matched,
          coordinates: x.coordinates,
          points: x.points.map(({ t, index }) => ({ device_time: new Date(t).toISOString(), index })),
        })),
        // Дараагийн хуудас энэ хуудасны сүүлийн цэгээс эхэлнэ: хоёр хуудасны хоорондох зам тасрахгүй.
        next_cursor: rows.length > q.limit && last !== undefined ? encodeCursor(last.t - 1) : null,
      };
    } catch (err) {
      if (err instanceof MapMatcherUnavailableError) {
        this.log.warn(`Valhalla боломжгүй: ${(err.cause as Error | undefined)?.message ?? err.message}`);
        throw new ServiceUnavailableException('Замын үйлчилгээ түр ажиллахгүй байна');
      }
      throw err;
    }
  }

  /** Эрх, ACL, хугацааны хүрээг шалгаад нэг хуудас уншина: `limit + 1` мөр (илүү нь — дараагийн хуудас бий). */
  async #read<Q extends { from: string; to: string; after?: string | undefined; limit: number }>(
    p: Principal,
    unitParam: string,
    query: unknown,
    schema: z.ZodType<Q>,
  ): Promise<{ unitId: string; q: Q; rows: Row[]; ignitionKnown: boolean; unit: VisibleUnit }> {
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
    const unitId = unitParam.toLowerCase();
    if (!UUID.test(unitId)) throw new BadRequestException('unit_id: UUID биш');
    const parsed = schema.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.path.join('.')).join(', '));
    const q = parsed.data;
    const fromMs = Date.parse(q.from);
    const toMs = Date.parse(q.to);
    if (!(fromMs < toMs) || toMs - fromMs > MAX_WINDOW_MS) {
      throw new BadRequestException('from < to, цонх ≤ 31 хоног');
    }
    const after = q.after === undefined ? fromMs - 1 : decodeCursor(q.after);

    const visible = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<VisibleUnit>(VISIBLE_SQL, [p.userId, unitId]),
    );
    const unit = visible[0];
    if (unit === undefined) throw new NotFoundException();
    const ignitionKnown = unit.ignition_sensor !== 'none';

    try {
      const rows = await this.ch.query(
        PAGE_SQL,
        {
          tenant: p.tenantId,
          unit: unitId,
          from: String(fromMs),
          to: String(toMs),
          after: String(after),
          invalid: 'include_invalid' in q && q.include_invalid === true ? 'true' : 'false',
          limit: String(q.limit + 1),
        },
        Row,
      );
      return { unitId, q, rows, ignitionKnown, unit };
    } catch (err) {
      if (err instanceof ClickHouseUnavailableError) {
        throw historyError(err, this.log);
      }
      throw err;
    }
  }
}
