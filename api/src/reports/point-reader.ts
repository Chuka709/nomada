import type { ClickHouseClient } from '../clickhouse/clickhouse-client';
import { ReportRejected } from './run-report';
import type { Points } from './segments';

/** Секунд тутам илгээдэг машины ~3 долоо хоног; ердийн 30 секундийнх 93 хоногт ~270 мянга. */
const MAX_POINTS = 2_000_000;
const RECORD = 29;
const USABLE = `has_position AND valid AND quality IN ('', 'OK')`;

// Sink-ийн давхардал merge-ээс өмнө харагдаж болно: нэг мөчөөс сүүлд орсон нэг цэг. Алиас баганаас өөр нэртэй.
const SQL = `SELECT toUnixTimestamp64Milli(device_time) AS t, toFloat64(latitude) AS la, toFloat64(longitude) AS lo,
    toFloat32(ifNull(speed_kmh, nan)) AS s, toInt8(ifNull(ignition, -1)) AS g
  FROM positions
 WHERE tenant_id = {tenant:UUID} AND unit_id = {unit:UUID} AND ${USABLE}
   AND device_time >= fromUnixTimestamp64Milli({from:Int64}) AND device_time < fromUnixTimestamp64Milli({to:Int64})
 ORDER BY device_time ASC, inserted_at DESC
 LIMIT 1 BY device_time
 LIMIT {limit:UInt32}
 FORMAT RowBinary`;

export function decodePoints(b: Buffer): Points {
  if (b.length % RECORD !== 0) throw new Error(`RowBinary: ${String(b.length)} байт`);
  const n = b.length / RECORD;
  const p: Points = {
    length: n,
    t: new Float64Array(n),
    lat: new Float64Array(n),
    lon: new Float64Array(n),
    speed: new Float32Array(n),
    ign: new Int8Array(n),
  };
  for (let i = 0, at = 0; i < n; i++, at += RECORD) {
    p.t[i] = b.readUInt32LE(at) + b.readInt32LE(at + 4) * 0x1_0000_0000;
    p.lat[i] = b.readDoubleLE(at + 8);
    p.lon[i] = b.readDoubleLE(at + 16);
    p.speed[i] = b.readFloatLE(at + 24);
    p.ign[i] = b.readInt8(at + 28);
  }
  return p;
}

export const readPoints =
  (ch: ClickHouseClient) =>
  async (tenantId: string, unitId: string, from: number, to: number, signal: AbortSignal): Promise<Points> => {
    const b = await ch.bytes(
      SQL,
      { tenant: tenantId, unit: unitId, from: String(from), to: String(to), limit: String(MAX_POINTS + 1) },
      signal,
    );
    const p = decodePoints(b);
    if (p.length > MAX_POINTS) throw new ReportRejected('too_many_points');
    return p;
  };

const BAD_SQL = `SELECT DISTINCT toUnixTimestamp64Milli(device_time) AS t FROM positions
 WHERE tenant_id = {tenant:UUID} AND unit_id = {unit:UUID} AND NOT (${USABLE})
   AND device_time >= fromUnixTimestamp64Milli({from:Int64}) AND device_time < fromUnixTimestamp64Milli({to:Int64})
 ORDER BY t LIMIT {limit:UInt32} FORMAT RowBinary`;
/** Байршил нь хүчингүй бичлэгийн цаг: төхөөрөмж холбоотой ч GPS нь ажиллаагүй. */
export const readBadTimes =
  (ch: ClickHouseClient) =>
  async (tenantId: string, unitId: string, from: number, to: number, signal: AbortSignal): Promise<Float64Array> => {
    const b = await ch.bytes(
      BAD_SQL,
      { tenant: tenantId, unit: unitId, from: String(from), to: String(to), limit: String(MAX_POINTS + 1) },
      signal,
    );
    if (b.length / 8 > MAX_POINTS) throw new ReportRejected('too_many_points');
    return Float64Array.from({ length: b.length / 8 }, (_, i) => Number(b.readBigInt64LE(i * 8)));
  };
