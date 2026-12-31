// M01/M08 «Энд сүлжээ тасардаг уу» (ADR-0051): холбоогүй машины сүүлийн байршлын орчимд өмнө нь сүлжээ тасарч байсан эсэх, хэр удаан.
// Tenant нь token-оос, машинууд нь ACL-аас. Хариунд бусад машины нэр, байршил орохгүй: зөвхөн тоо.
import { BadRequestException, Controller, ForbiddenException, Get, Header, Inject, Logger, Query, UnprocessableEntityException } from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { ClickHouseClient, ClickHouseUnavailableError } from '../clickhouse/clickhouse-client';
import { DatabaseService } from '../db/database.service';
import { historyError } from '../history/history-error';
import { unitList, unitParams } from '../history/network';
import { ClickHouseStates } from './clickhouse-states';
import { type RawState, StateStore, StateUnavailableError } from './state-store';
import { toUnitState } from './unit-state';

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
export const MAX_GAP_UNITS = 10;
const MAX_UNITS = 5000;
/** Хэдэн хоногийн түүх. Паркийн өгөгдөл их бол богиносгоно: ClickHouse-ийн 3 секундэд багтах хэмжээ. */
const WINDOWS_DAYS = [90, 30, 7] as const;
const MAX_POINTS = 5_000_000;
const RADIUS_M = 3000;
/** Нэг газрын хамгийн сүүлийн хэдэн тасралтаар хугацааг тооцох. */
const MAX_STARTS = 12;
const MERGE_MS = 5 * MINUTE_MS;
const MIN_LOSS_MS = 2 * MINUTE_MS;
/** Одоогийн аяллыг «тасралгүй өнгөрсөн» гэж тоолохгүй. */
const CURRENT_TRIP_MS = 3 * 3_600_000;
const MIN_PASSES = 3;
/** Ганц тохиолдлоор «ихэвчлэн» гэхгүй. */
const MIN_LOSSES = 2;
const USUAL_SHARE = 0.2;

const GapsQuery = z.object({
  unit_ids: z
    .string()
    .max(MAX_GAP_UNITS * 40)
    .transform((s) => [...new Set(s.toLowerCase().split(','))])
    .pipe(z.array(z.uuid()).min(1).max(MAX_GAP_UNITS)),
});

// Зөвхөн операторын кодоо илгээдэг Teltonika: бусад протоколын 0 нь «сүлжээгүй» гэсэн үг биш (ADR-0036).
const REPORTS_OPERATOR = `protocol = 'teltonika' AND mapContains(params_int, 'operator')`;

const UNITS_SQL = `SELECT v.unit_id::text AS id FROM app.visible_unit_ids($1) v ORDER BY v.unit_id LIMIT $2`;

const COUNT_SQL = `SELECT ${WINDOWS_DAYS.map((d) => `countIf(device_time >= now64(3) - toIntervalDay(${String(d)})) AS d${String(d)}`).join(', ')}
    FROM positions WHERE tenant_id = {tenant:UUID} AND unit_id IN ${unitList('units')}
     AND device_time >= now64(3) - toIntervalDay(${String(WINDOWS_DAYS[0])}) FORMAT JSONEachRow`;

// Газар бүрийн 3 км-ийн цэгүүд. Сүлжээтэй цэгийн дараах (≤ 30 минут) эхний сүлжээгүй цэг нь тасралтын эхлэл.
// Багцын давталтыг (at least once) хамгаалах шаардлагагүй: ижил мөр шинэ эхлэл үүсгэхгүй.
const PLACES_SQL = `WITH near AS (
    SELECT unit_id AS u, toUnixTimestamp64Milli(device_time) AS t, params_int['operator'] AS op,
           arrayJoin(arrayFilter(i -> pow((latitude - {lats:Array(Float64)}[i]) * 110540, 2)
             + pow((longitude - {lons:Array(Float64)}[i]) * 111320 * cos(radians({lats:Array(Float64)}[i])), 2) <= ${String(RADIUS_M ** 2)},
             arrayEnumerate({lats:Array(Float64)}))) AS place
      FROM positions
     WHERE tenant_id = {tenant:UUID} AND unit_id IN ${unitList('units')} AND device_time >= now64(3) - toIntervalDay({days:UInt16})
       AND ${REPORTS_OPERATOR} AND has_position AND valid AND latitude BETWEEN {lat0:Float64} AND {lat1:Float64} AND longitude BETWEEN {lon0:Float64} AND {lon1:Float64}
  ), pairs AS (
    SELECT u, t, place, op, lagInFrame(t, 1, 0) OVER w AS pt, lagInFrame(op, 1, 0) OVER w AS po
      FROM near WHERE NOT (has({own:Array(UUID)}, u) AND t > {last:Array(Int64)}[indexOf({own:Array(UUID)}, u)] - ${String(CURRENT_TRIP_MS)})
    WINDOW w AS (PARTITION BY place, u ORDER BY t, op DESC ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)
  )
  SELECT place, uniqExactIf((u, intDiv(t, ${String(DAY_MS)})), op > 0) AS passes, uniqExactIf((u, intDiv(t, ${String(DAY_MS)})), start) AS losses,
         arraySlice(arrayReverseSort(x -> x.2, groupUniqArrayIf((toString(u), t), start)), 1, ${String(MAX_STARTS)}) AS starts
    FROM (SELECT *, op = 0 AND po > 0 AND t - pt <= 1800000 AS start FROM pairs) GROUP BY place FORMAT JSONEachRow`;

/** Тасралт бүрд нэг SELECT: хугацааны муж нь анхдагч түлхүүрээр шүүгдэнэ. Залгагдах нь зөвхөн параметрийн дугаар. */
const endsSql = (count: number): string =>
  `${Array.from({ length: count }, (_, i) => String(i))
    .map(
      (k) => `SELECT ${k} AS i, min(toUnixTimestamp64Milli(device_time)) AS e FROM (
        SELECT device_time FROM positions WHERE tenant_id = {tenant:UUID} AND unit_id = {u${k}:UUID}
           AND device_time > fromUnixTimestamp64Milli({t${k}:Int64}) AND device_time <= fromUnixTimestamp64Milli({t${k}:Int64}) + toIntervalDay(1)
           AND ${REPORTS_OPERATOR} AND params_int['operator'] > 0
      ) HAVING count() > 0`,
    )
    .join(' UNION ALL ')} FORMAT JSONEachRow`;

const num = z.coerce.number();
const CountRow = z.record(z.string(), num);
const PlaceRow = z.object({ place: num, passes: num, losses: num, starts: z.array(z.tuple([z.uuid(), num])) });
const EndRow = z.object({ i: num, e: num });

export interface NetworkGap {
  unit_id: string;
  silent_since: string;
  kind: 'usual' | 'unusual' | 'unknown';
  /** Энд сүлжээ нь тасарсан машин-өдөр. */
  losses: number;
  /** Энд сүлжээтэй явсан машин-өдөр. */
  passes: number;
  typical_s: number | null;
  longest_s: number | null;
  /** Ердийнхөөс удаан чимээгүй. */
  overdue: boolean;
}

export interface Loss {
  unit: string;
  from: number;
  to: number;
}
/** Захын хэсэгт сүлжээ анивчихад нэг тасралт олон болж хуваагдахгүй; богиныг хаяна. */
export function mergeLosses(list: readonly Loss[]): number[] {
  const out: Loss[] = [];
  for (const x of [...list].sort((a, b) => a.unit.localeCompare(b.unit) || a.from - b.from)) {
    const prev = out.at(-1);
    if (prev?.unit === x.unit && x.from - prev.to <= MERGE_MS) prev.to = Math.max(prev.to, x.to);
    else out.push({ ...x });
  }
  return out.map((x) => x.to - x.from).filter((ms) => ms >= MIN_LOSS_MS).sort((a, b) => a - b);
}

export function explain(p: { passes: number; losses: number; durations: readonly number[]; silentMs: number }): Omit<NetworkGap, 'unit_id' | 'silent_since'> {
  const { passes, losses, durations } = p;
  const longest = durations.at(-1);
  const typical = durations[Math.floor((durations.length - 1) / 2)];
  const base = { losses, passes, typical_s: null, longest_s: null, overdue: false };
  if (losses > 0 && losses >= passes * USUAL_SHARE) {
    // Байнга тасардаг ч хэр удаан нь мэдэгдэхгүй: «ховор» гэж ч хэлэхгүй.
    if (longest === undefined || typical === undefined || losses < MIN_LOSSES) return { ...base, kind: 'unknown' };
    return {
      ...base, kind: 'usual', typical_s: Math.round(typical / 1000), longest_s: Math.round(longest / 1000),
      overdue: p.silentMs > longest + Math.max(longest / 2, 15 * MINUTE_MS),
    };
  }
  return { ...base, kind: passes >= MIN_PASSES ? 'unusual' : 'unknown' };
}

interface Silent {
  id: string;
  lat: number;
  lon: number;
  last: number;
  seen: number;
}

@Controller('v1/network/gaps')
export class NetworkGapsController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ClickHouseClient) private readonly ch: ClickHouseClient,
    @Inject(StateStore) private readonly store: StateStore,
    @Inject(ClickHouseStates) private readonly history: ClickHouseStates,
  ) {}

  private readonly log = new Logger(NetworkGapsController.name);

  /** OpenAPI `listNetworkGaps`: холбоотой, байршилгүй, харах эрхгүй машин хариунд орохгүй. */
  @SupportView()
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal, @Query() query: unknown): Promise<{ data: NetworkGap[] }> {
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
    const parsed = GapsQuery.safeParse(query);
    if (!parsed.success) throw new BadRequestException(`unit_ids: 1–${String(MAX_GAP_UNITS)} UUID`);
    const units = (await this.db.withTenant(p.tenantId, (tx) => tx.query<{ id: string }>(UNITS_SQL, [p.userId, MAX_UNITS + 1]))).map((u) => u.id);
    if (units.length > MAX_UNITS) {
      throw new UnprocessableEntityException({ code: 'history_too_large', message: 'Хэт олон машин байна' });
    }
    const visible = new Set(units);
    const asked = parsed.data.unit_ids.filter((id) => visible.has(id));
    try {
      const now = Date.now();
      const raw = await this.#states(p.tenantId, asked);
      const silent = asked.flatMap((id, i): Silent[] => {
        const s = toUnitState(id, raw[i] ?? { pos: null, seenMs: null }, now);
        const seen = s.connection.last_message_at;
        if (s.connection.status !== 'offline' || !s.position || s.device_time === null || seen === null) return [];
        return [{ id, lat: s.position.lat, lon: s.position.lon, last: Date.parse(s.device_time), seen: Date.parse(seen) }];
      });
      if (silent.length === 0) return { data: [] };
      return { data: await this.#explain(p.tenantId, units, silent, now) };
    } catch (err) {
      if (err instanceof ClickHouseUnavailableError) throw historyError(err, this.log);
      if (err instanceof StateUnavailableError && err.cause instanceof ClickHouseUnavailableError) throw historyError(err.cause, this.log);
      throw err;
    }
  }

  async #states(tenant: string, ids: readonly string[]): Promise<RawState[]> {
    try {
      return await this.store.getMany(tenant, ids);
    } catch (err) {
      if (!(err instanceof StateUnavailableError)) throw err;
      return this.history.getMany(tenant, ids);
    }
  }

  async #explain(tenant: string, units: readonly string[], silent: readonly Silent[], now: number): Promise<NetworkGap[]> {
    const scope = { tenant, ...unitParams('units', units) };
    const [count] = await this.ch.query(COUNT_SQL, scope, CountRow);
    // Хамгийн богино цонх нь хэтэрсэн ч асууна: хугацааны хязгаарыг ClickHouse өөрөө барина.
    const days = WINDOWS_DAYS.find((d) => (count?.[`d${String(d)}`] ?? 0) <= MAX_POINTS) ?? WINDOWS_DAYS[2];
    // Нэг бааз дээр зогссон машинууд нэг газар: тооцоог давтахгүй. ~1 км-ийн нүд, 3 км-ийн радиуст үл ялиг.
    const cellOf = (x: Silent): string => `${x.lat.toFixed(2)},${x.lon.toFixed(2)}`;
    const places = [...new Map(silent.map((x) => [cellOf(x), x])).values()];
    const placeOf = new Map(places.map((x, i) => [cellOf(x), i + 1]));
    const [lats, lons] = [places.map((x) => x.lat), places.map((x) => x.lon)];
    const dLat = RADIUS_M / 110_540;
    const dLon = RADIUS_M / (111_320 * Math.cos((Math.min(85, Math.max(...lats.map(Math.abs))) * Math.PI) / 180));
    const rows = await this.ch.query(
      PLACES_SQL,
      {
        ...scope, days: String(days), lats: `[${lats.join(',')}]`, lons: `[${lons.join(',')}]`,
        own: `[${silent.map((x) => `'${x.id}'`).join(',')}]`, last: `[${silent.map((x) => String(x.last)).join(',')}]`,
        lat0: String(Math.min(...lats) - dLat), lat1: String(Math.max(...lats) + dLat),
        lon0: String(Math.min(...lons) - dLon), lon1: String(Math.max(...lons) + dLon),
      },
      PlaceRow,
    );
    const starts = rows.flatMap((r) => r.starts.map(([unit, from]) => ({ place: r.place, unit, from })));
    const ends = await this.#ends(tenant, starts);
    return silent.map((x) => {
      const place = placeOf.get(cellOf(x));
      const r = rows.find((y) => y.place === place);
      const losses = starts.flatMap((s, k): Loss[] => {
        const to = ends.get(k);
        return s.place === place && to !== undefined ? [{ unit: s.unit, from: s.from, to }] : [];
      });
      return {
        unit_id: x.id, silent_since: new Date(x.seen).toISOString(),
        ...explain({ passes: r?.passes ?? 0, losses: r?.losses ?? 0, durations: mergeLosses(losses), silentMs: now - x.seen }),
      };
    });
  }

  /** Тасралт бүрийн дараах эхний сүлжээтэй цэг, 24 цагийн дотор. */
  async #ends(tenant: string, starts: readonly { unit: string; from: number }[]): Promise<Map<number, number>> {
    if (starts.length === 0) return new Map();
    const params: Record<string, string> = { tenant };
    starts.forEach((s, i) => {
      params[`u${String(i)}`] = s.unit;
      params[`t${String(i)}`] = String(s.from);
    });
    const rows = await this.ch.query(endsSql(starts.length), params, EndRow);
    return new Map(rows.map((r) => [r.i, r.e]));
  }
}
