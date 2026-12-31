// Төхөөрөмжийн өөрөө мэдэгдсэн огцом үйлдэл (акселерометр): Traccar-ийн нэрээр `alarm` параметрт, таслалаар хэд хэд байж болно.
import type { ClickHouseClient } from '../clickhouse/clickhouse-client';
import { HARSH, type HarshEvents } from './driver-score';
import { ReportRejected } from './rejected';

const MAX_EVENTS = 200_000;
const RECORD = 9;
const bit = (name: string, value: number): string => `(position(params_str['alarm'], '${name}') > 0) * ${String(value)}`;
const SQL = `SELECT toUnixTimestamp64Milli(device_time) AS t,
    toUInt8(groupBitOr(${bit('hardAcceleration', HARSH.accel)} + ${bit('hardBraking', HARSH.brake)} + ${bit('hardCornering', HARSH.corner)})) AS k
  FROM positions
 WHERE tenant_id = {tenant:UUID} AND unit_id = {unit:UUID} AND position(params_str['alarm'], 'hard') > 0
   AND device_time >= fromUnixTimestamp64Milli({from:Int64}) AND device_time < fromUnixTimestamp64Milli({to:Int64})
 GROUP BY device_time HAVING k > 0 ORDER BY t LIMIT {limit:UInt32} FORMAT RowBinary`;

export const readHarsh =
  (ch: ClickHouseClient) =>
  async (tenantId: string, unitId: string, from: number, to: number, signal: AbortSignal): Promise<HarshEvents> => {
    const b = await ch.bytes(SQL, { tenant: tenantId, unit: unitId, from: String(from), to: String(to), limit: String(MAX_EVENTS + 1) }, signal);
    const n = b.length / RECORD;
    if (!Number.isInteger(n)) throw new Error(`RowBinary: ${String(b.length)} байт`);
    if (n > MAX_EVENTS) throw new ReportRejected('too_many_points');
    return {
      t: Float64Array.from({ length: n }, (_, i) => Number(b.readBigInt64LE(i * RECORD))),
      kind: Uint8Array.from({ length: n }, (_, i) => b.readUInt8(i * RECORD + 8)),
    };
  };
