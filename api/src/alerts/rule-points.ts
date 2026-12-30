// Дүрмээр шалгах түүхийн цэгүүд (ClickHouse): турших, өнгөрсөн хугацаанд дахин тооцоход ижил уншина.
import { z } from 'zod';
import { type ClickHouseClient, escapeParam } from '../clickhouse/clickhouse-client';
import { readSensor, type SensorFormula } from '../sensors/sensor';
import type { Point } from './evaluate';

const FIX = `(has_position AND valid AND quality IN ('', 'OK'))`;
export const SPAN = `tenant_id = {tenant:UUID} AND (${FIX} OR {signals:Bool})
   AND device_time >= fromUnixTimestamp64Milli({from:Int64}) AND device_time < fromUnixTimestamp64Milli({to:Int64})`;
const POINTS_SQL = `SELECT toUnixTimestamp64Milli(device_time) AS t, latitude AS lat, longitude AS lon,
    speed_kmh AS spd, ignition AS ign, ${FIX} AS fix,
    has_position AND (quality IN ('NO_FIX', 'OUT_OF_RANGE') OR (quality = '' AND NOT valid)) AS lost,
    multiIf(NOT {signals:Bool}, NULL, mapContains(params_float, 'power'), params_float['power'],
      mapContains(params_float, 'pwr_ext'), params_float['pwr_ext'],
      mapContains(params_int, 'power'), toFloat64(params_int['power']),
      mapContains(params_int, 'pwr_ext'), toFloat64(params_int['pwr_ext']), NULL) AS pwr,
    if({signals:Bool}, concat(params_str['alarm'], ',', params_str['command']), '') AS alarm,
    arrayMap(p -> multiIf(mapContains(params_float, p), params_float[p],
      mapContains(params_int, p), toFloat64(params_int[p]), NULL), {params:Array(String)}) AS vals
  FROM positions
 WHERE ${SPAN} AND unit_id = {unit:UUID}
 ORDER BY device_time ASC, fix DESC, inserted_at DESC
 LIMIT 1 BY device_time, alarm
 LIMIT {limit:UInt32}
 FORMAT JSONEachRow`;

const num = z.coerce.number();
const Bool = z.union([z.boolean(), z.number().transform((v) => v !== 0)]);
const PointRow = z.object({
  t: num,
  lat: num,
  lon: num,
  spd: z.union([z.null(), num]),
  ign: z.union([z.null(), Bool]),
  fix: Bool,
  lost: Bool,
  pwr: z.union([z.null(), num]),
  alarm: z.string(),
  vals: z.array(z.union([z.null(), num])),
});

/** ClickHouse-ийн Array(String) параметр. */
const list = (a: readonly string[]): string => `[${a.map((s) => `'${escapeParam(s).replaceAll("'", "\\'")}'`).join(',')}]`;

/** `sensors` — дүрмийн мэдрэгчийн нөхцөл бүрд энэ машины ижил нэртэй мэдрэгч, дарааллаараа. */
export async function readRulePoints(
  ch: ClickHouseClient,
  params: { tenant: string; unit: string; from: string; to: string; signals: string },
  sensors: readonly (SensorFormula | undefined)[],
  hasIgnition: boolean,
  limit: number,
  signal?: AbortSignal,
): Promise<Point[]> {
  const sources = [...new Set(sensors.flatMap((s) => s?.sources.map((x) => x.param) ?? []))];
  const rows = await ch.query(POINTS_SQL, { ...params, limit: String(limit), params: list(sources) }, PointRow, signal);
  const at = new Map(sources.map((x, i) => [x, i] as const));
  return rows.map(({ vals, ...r }) => {
    const ign = hasIgnition ? r.ign : null;
    const read = (param: string): number | null => vals[at.get(param) ?? -1] ?? null;
    return { ...r, ign, sensors: sensors.map((s) => (s ? readSensor(s, read, r.t, ign) : null)) };
  });
}
