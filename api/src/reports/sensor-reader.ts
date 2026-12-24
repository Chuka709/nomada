import { z } from 'zod';
import { type ClickHouseClient, escapeParam } from '../clickhouse/clickhouse-client';
import type { Bucket, ReportSensor } from './sensor-table';

/** Нэг асуулгын мэдрэгч, хүснэгтийн цэг: параметр URL-аар явдаг (ClickHouse ≤ 1 МБ). */
const MAX_PER_QUERY = 10;
const MAX_POINTS = 2_000;

const n = z.coerce.number();
const BucketRow = z.object({ s: n, d: n, per: n, ok: n, cnt: n, total: n, lo: n, hi: n, first: n, t0: n, last: n, t1: n });

/** Мэдрэгч бүрийн утга: бичлэгт байгаа эхний эх параметр. Нэр, үржүүлэгч нь асуулгын параметр. */
const valueExpr = (s: ReportSensor, i: number): string =>
  `multiIf(${s.sources
    .map((_, k) => {
      const [name, factor] = [`{n${String(i)}_${String(k)}:String}`, `{f${String(i)}_${String(k)}:Float64}`];
      return `mapContains(params_float, ${name}), params_float[${name}] * ${factor}, mapContains(params_int, ${name}), toFloat64(params_int[${name}]) * ${factor}`;
    })
    .join(', ')}, nan)`;

// Sink-ийн давхардал merge-ээс өмнө харагдаж болно (LIMIT 1 BY). Асаалт тодорхойгүй бичлэгийг хасахгүй. `seg` — тохируулгын
// хүснэгтийн хэсэг: дотор нь шулуун тул бүлгийн дундаж, бага, ихийг дараа нь тохируулахад яг зөв (sensor-table.ts).
const sql = (sensors: readonly ReportSensor[]): string => `SELECT s - 1 AS s, d, per, ok, count() AS cnt, sum(v) AS total,
    min(v) AS lo, max(v) AS hi, argMin(v, (ms, dedupe_hash)) AS first, min(ms) AS t0, argMax(v, (ms, dedupe_hash)) AS last, max(ms) AS t1
  FROM (
    SELECT i AS s, d, per, ms, dedupe_hash, v, arrayCount(b -> b <= v, {xs:Array(Array(Array(Float64)))}[i][per + 1]) AS seg,
           toUInt8(v >= {lo:Array(Array(Float64))}[i][per + 1] AND v <= {hi:Array(Array(Float64))}[i][per + 1]
             AND ({ign:Array(UInt8)}[i] = 0 OR ifNull(ignition, true))) AS ok
      FROM (
        SELECT i, d, ms, dedupe_hash, ignition, vs[i] AS v, arrayCount(b -> b <= ms, {starts:Array(Array(Int64))}[i]) AS per
          FROM (
            SELECT toUnixTimestamp64Milli(device_time) AS ms, dedupe_hash, ignition, [${sensors.map(valueExpr).join(', ')}] AS vs,
                   arrayCount(b -> b <= ms, {days:Array(Int64)}) - 1 AS d
              FROM positions
             WHERE tenant_id = {tenant:UUID} AND unit_id = {unit:UUID}
               AND device_time >= fromUnixTimestamp64Milli({from:Int64}) AND device_time < fromUnixTimestamp64Milli({to:Int64})
             ORDER BY device_time, dedupe_hash, inserted_at DESC LIMIT 1 BY device_time, dedupe_hash
          ) ARRAY JOIN arrayEnumerate(vs) AS i
         WHERE isFinite(v)
      )
  )
 GROUP BY s, d, per, seg, ok ORDER BY s, d, per, seg, ok FORMAT JSONEachRow`;

const list = (items: readonly (string | number)[]): string => `[${items.map(String).join(',')}]`;
const pointsOf = (s: ReportSensor): number => s.calibrations.reduce((sum, c) => sum + c.table.length, 0);
export function batches(sensors: readonly ReportSensor[]): { from: number; list: ReportSensor[] }[] {
  const out: { from: number; list: ReportSensor[]; points: number }[] = [];
  sensors.forEach((s, i) => {
    const last = out.at(-1);
    const points = pointsOf(s);
    if (last && last.list.length < MAX_PER_QUERY && last.points + points <= MAX_POINTS) {
      last.list.push(s);
      last.points += points;
    } else out.push({ from: i, list: [s], points });
  });
  return out;
}

/** `days` — өдрийн эхлэлүүд ба төгсгөл (Unix мс). `ignition`: асаалтын утас холбоотой эсэх. */
export const readSensorBuckets =
  (ch: ClickHouseClient) =>
  async (
    tenantId: string, unitId: string, sensors: readonly ReportSensor[], ignition: boolean, days: readonly number[], signal: AbortSignal,
  ): Promise<Bucket[]> => {
    const out: Bucket[] = [];
    for (const { from, list: some } of batches(sensors)) {
      const rows = await ch.query(
        sql(some),
        {
          tenant: tenantId,
          unit: unitId,
          from: String(days[0] ?? 0),
          to: String(days.at(-1) ?? 0),
          days: list(days.slice(0, -1)),
          starts: list(some.map((s) => list(s.calibrations.flatMap((c) => (c.valid_from ? [Date.parse(c.valid_from)] : []))))),
          lo: list(some.map((s) => list(s.calibrations.map((c) => c.valid_min ?? -Number.MAX_VALUE)))),
          hi: list(some.map((s) => list(s.calibrations.map((c) => c.valid_max ?? Number.MAX_VALUE)))),
          xs: list(some.map((s) => list(s.calibrations.map((c) => list(c.table.map((p) => p.x)))))),
          // Асаалтын утасгүй машинд асаалт бодит биш: хасах үндэслэл болохгүй.
          ign: list(some.map((s) => (s.only_ignition_on && ignition ? 1 : 0))),
          ...Object.fromEntries(
            some.flatMap((s, i) =>
              s.sources.flatMap((x, k) => [
                [`n${String(i)}_${String(k)}`, escapeParam(x.param)],
                [`f${String(i)}_${String(k)}`, String(x.factor)],
              ]),
            ),
          ),
        },
        BucketRow,
        signal,
      );
      for (const r of rows) {
        out.push({
          sensor: from + r.s, day: r.d, per: r.per, ok: r.ok === 1, n: r.cnt, total: r.total, min: r.lo, max: r.hi,
          first: r.first, firstAt: r.t0, last: r.last, lastAt: r.t1,
        });
      }
    }
    return out;
  };
