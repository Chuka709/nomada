// Суурилуулалтын шалгалт (ADR-0023 §4). «Ирээгүй» нь «муу» биш: төхөөрөмж тухайн утгыг огт илгээдэггүй байж болно.
// Зөвхөн холбосноос хойших өгөгдөл: байршил, асаалтыг төхөөрөмжийн цагаар шалгана. Эс бөгөөс өөр машинд байхдаа
// хуримтлуулсан бичлэг нь шалгалтыг хуурамчаар давуулна.
import { z } from 'zod';
import type { ClickHouseClient } from '../clickhouse/clickhouse-client';

/** Эхний мессежээс хойш үүнээс удаан ирээгүй утгыг «энэ төхөөрөмж илгээдэггүй» гэнэ. */
export const SILENT_MS = 10 * 60_000;

const FIX = `(has_position AND valid AND quality IN ('', 'OK') AND fresh)`;
const SQL = `SELECT count() AS n,
    toUnixTimestamp64Milli(min(server_time)) AS first, toUnixTimestamp64Milli(max(server_time)) AS last,
    countIf(${FIX}) AS fixes, argMaxIf(latitude, device_time, ${FIX}) AS lat, argMaxIf(longitude, device_time, ${FIX}) AS lon,
    toUnixTimestamp64Milli(maxIf(device_time, ${FIX})) AS fix_at,
    argMaxIf(satellites, device_time, ${FIX} AND satellites BETWEEN 1 AND 60) AS sats,
    countIf(fresh AND ignition) AS ign_on, countIf(fresh AND NOT ignition) AS ign_off,
    argMaxIf(ignition, device_time, fresh AND ignition IS NOT NULL) AS ign,
    countIf(fresh AND isFinite(pwr)) AS pwr_n, argMaxIf(pwr, device_time, fresh AND isFinite(pwr)) AS volts
  FROM (
    SELECT server_time, device_time, has_position, valid, quality, latitude, longitude, satellites, ignition,
           device_time >= fromUnixTimestamp64Milli({since:Int64}) AS fresh,
           multiIf(mapContains(params_float, 'power'), params_float['power'],
             mapContains(params_float, 'pwr_ext'), params_float['pwr_ext'],
             mapContains(params_int, 'power'), toFloat64(params_int['power']),
             mapContains(params_int, 'pwr_ext'), toFloat64(params_int['pwr_ext']), nan) AS pwr
      FROM positions
     WHERE tenant_id = {tenant:UUID} AND unit_id = {unit:UUID} AND server_time >= fromUnixTimestamp64Milli({since:Int64})
  ) FORMAT JSONEachRow`;

const num = z.coerce.number();
const Row = z.object({
  n: num,
  first: num,
  last: num,
  fixes: num,
  lat: num,
  lon: num,
  fix_at: num,
  sats: z.union([z.null(), num]),
  ign_on: num,
  ign_off: num,
  ign: z.union([z.null(), z.boolean(), z.number().transform((v) => v !== 0)]),
  pwr_n: num,
  volts: z.union([z.null(), num]),
});
export type Signals = z.infer<typeof Row>;

export interface Checks {
  /** Төхөөрөмжийг холбосон цаг. */
  since: string;
  /** Серверийн цаг: утасны цаг зөрсөн ч хүлээсэн хугацаа зөв. */
  checked_at: string;
  connection: { status: 'ok' | 'waiting'; messages: number; last_at: string | null };
  gps: {
    status: 'ok' | 'waiting' | 'not_sent';
    position: { lat: number; lon: number; at: string } | null;
    satellites: number | null;
  };
  /** `seen_on`, `seen_off` хоёулаа байж «болсон». `not_wired` — суурилуулагч утасгүй гэж баталсан. */
  ignition: { status: 'ok' | 'waiting' | 'not_sent' | 'not_wired'; seen_on: boolean; seen_off: boolean; now: boolean | null };
  power: { status: 'ok' | 'waiting' | 'not_sent'; volts: number | null };
  /** Тайлбаргүй дуусгаж болно. */
  complete: boolean;
}

export function toChecks(s: Signals, opts: { since: number; wired: boolean; now: number }): Checks {
  const heard = s.n > 0;
  // Утга ирээгүй: хангалттай удаан сонссон бол илгээдэггүй гэж үзнэ.
  const missing = heard && opts.now - s.first >= SILENT_MS ? 'not_sent' : 'waiting';
  const gps = s.fixes > 0 ? 'ok' : missing;
  const on = s.ign_on > 0;
  const off = s.ign_off > 0;
  const ignition = !opts.wired ? 'not_wired' : on && off ? 'ok' : on || off ? 'waiting' : missing;
  return {
    since: new Date(opts.since).toISOString(),
    checked_at: new Date(opts.now).toISOString(),
    connection: { status: heard ? 'ok' : 'waiting', messages: s.n, last_at: heard ? new Date(s.last).toISOString() : null },
    gps: {
      status: gps,
      position: gps === 'ok' ? { lat: s.lat, lon: s.lon, at: new Date(s.fix_at).toISOString() } : null,
      satellites: gps === 'ok' && s.sats ? s.sats : null,
    },
    ignition: { status: ignition, seen_on: on, seen_off: off, now: on || off ? s.ign : null },
    power: { status: s.pwr_n > 0 ? 'ok' : missing, volts: s.pwr_n > 0 && s.volts !== null ? Math.round(s.volts * 10) / 10 : null },
    complete: heard && gps === 'ok' && ignition !== 'waiting',
  };
}

/** Дуудагч машин, ажлын эрхийг шалгасан байна. ClickHouse хүрэхгүй бол `ClickHouseUnavailableError`. */
export async function readChecks(
  ch: ClickHouseClient,
  q: { tenant: string; unit: string; since: Date; wired: boolean },
): Promise<Checks> {
  const since = q.since.getTime();
  const [row] = await ch.query(SQL, { tenant: q.tenant, unit: q.unit, since: String(since) }, Row);
  if (!row) throw new Error('нэгтгэл мөр буцаасангүй');
  return toChecks(row, { since, wired: q.wired, now: Date.now() });
}
