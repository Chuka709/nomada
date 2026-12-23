import { z } from 'zod';
import type { ClickHouseClient } from '../clickhouse/clickhouse-client';

const WINDOW_MS = 5 * 60_000;
const SQL = `SELECT latitude AS lat, longitude AS lon FROM positions
 WHERE tenant_id = {tenant:UUID} AND unit_id = {unit:UUID} AND has_position AND valid AND quality IN ('', 'OK')
   AND device_time BETWEEN fromUnixTimestamp64Milli({from:Int64}) AND fromUnixTimestamp64Milli({to:Int64})
 ORDER BY abs(toUnixTimestamp64Milli(device_time) - {at:Int64}) LIMIT 1
 FORMAT JSONEachRow`;
const Row = z.object({ lat: z.coerce.number(), lon: z.coerce.number() });

/** Тухайн мөчид хамгийн ойр (± 5 мин) найдвартай байрлал. Дуудагч машиныг харах эрхийг шалгасан байна. */
export async function positionAt(
  ch: ClickHouseClient,
  tenant: string,
  unit: string,
  at: number,
): Promise<{ lat: number; lon: number } | null> {
  const params = { tenant, unit, at: String(at), from: String(at - WINDOW_MS), to: String(at + WINDOW_MS) };
  return (await ch.query(SQL, params, Row))[0] ?? null;
}
