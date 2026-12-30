// Valkey унтарсан үеийн сүүлийн төлөв (docs/12 «Эвдрэлийн үеийн зан төлөв»: «Сүүлийн төлөв удаан (ClickHouse-аас)»).
// `gps.positions`-оос unit бүрийн сүүлийн OK байршил ба сүүлийн мессежийн цаг — Valkey-ийн hash-тай ижил хэлбэрээр
// (`RawState`), тиймээс `toUnitState` хоёуланд нэг. HTTP интерфэйс (8123), хүсэлт бүр timeout-той.
// Асуулга tenant_id + дуудагчийн ACL-ээр шүүсэн unit_id-аар хязгаарлагдана (CLAUDE.md).
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { ClickHouseClient, ClickHouseUnavailableError } from '../clickhouse/clickhouse-client';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { StateUnavailableError, type RawState } from './state-store';

// `lookback` хоногоос хуучин мэдээг уншихгүй (партицаар хязгаарлана) — тэр машин «холбогдож байгаагүй» харагдана.
const SQL = `SELECT
    toString(unit_id) AS id,
    argMaxIf(latitude, device_time, quality = 'OK' AND has_position) AS lat,
    argMaxIf(longitude, device_time, quality = 'OK' AND has_position) AS lon,
    -- Float32 → JSON: 69.00002 гэх мэт; Valkey-ийн утгатай ойр байлгахаар бөөрөнхийлнө.
    argMaxIf(round(speed_kmh, 2), device_time, quality = 'OK' AND has_position) AS speed_kmh,
    argMaxIf(course_deg, device_time, quality = 'OK' AND has_position) AS course_deg,
    argMaxIf(round(altitude_m, 1), device_time, quality = 'OK' AND has_position) AS altitude_m,
    argMaxIf(satellites, device_time, quality = 'OK' AND has_position) AS satellites,
    argMaxIf(ignition, device_time, quality = 'OK' AND has_position) AS ignition,
    toUnixTimestamp64Milli(maxIf(device_time, quality = 'OK' AND has_position)) AS device_ms,
    toUnixTimestamp64Milli(argMaxIf(server_time, device_time, quality = 'OK' AND has_position)) AS server_ms,
    countIf(quality = 'OK' AND has_position) AS good,
    toUnixTimestamp64Milli(max(server_time)) AS seen_ms,
    -- Сүүлийн 500 GPS дохиогүй бичлэгээс сүүлийн байршлаас хойших эхнийх нь, сүүлийнх нь (0 — байхгүй).
    arrayFilter(t -> -t > device_ms OR good = 0,
      groupArraySortedIf(500)(-toUnixTimestamp64Milli(device_time), quality IN ('NO_FIX', 'OUT_OF_RANGE'))) AS lost,
    if(empty(lost), 0, -arrayMax(lost)) AS nofix_from,
    if(empty(lost), 0, -arrayMin(lost)) AS nofix_ms
  FROM positions
 WHERE tenant_id = {tenant:UUID}
   AND unit_id IN {units:Array(UUID)}
   AND device_time >= now64(3) - toIntervalDay({lookback:UInt16})
 GROUP BY unit_id
 FORMAT JSONEachRow`;

const num = z.coerce.number();
const Row = z.object({
  id: z.string(),
  lat: num,
  lon: num,
  speed_kmh: num.nullable(),
  course_deg: num.nullable(),
  altitude_m: num.nullable(),
  satellites: num.nullable(),
  ignition: z.boolean().nullable(),
  device_ms: num,
  server_ms: num,
  good: num,
  seen_ms: num,
  nofix_from: num,
  nofix_ms: num,
});
type Row = z.infer<typeof Row>;

/** ClickHouse-ийн мөр → Valkey-ийн `pos` JSON (ValkeySink.positionNode), `seen_ms`, `nofix_*`. */
export function rowToRaw(r: Row): RawState {
  const seenMs = r.seen_ms > 0 ? String(r.seen_ms) : null;
  const noFix = r.nofix_ms > 0 ? { noFixFrom: String(r.nofix_from), noFixMs: String(r.nofix_ms) } : {};
  if (r.good <= 0) return { pos: null, seenMs, ...noFix };
  const pos: Record<string, unknown> = {
    lat: r.lat,
    lon: r.lon,
    device_time: new Date(r.device_ms).toISOString(),
    server_time: new Date(r.server_ms).toISOString(),
  };
  if (r.speed_kmh !== null) pos.speed_kmh = r.speed_kmh;
  if (r.course_deg !== null) pos.course_deg = r.course_deg;
  if (r.altitude_m !== null) pos.altitude_m = r.altitude_m;
  if (r.satellites !== null) pos.satellites = r.satellites;
  if (r.ignition !== null) pos.ignition = r.ignition;
  return { pos: JSON.stringify(pos), seenMs, ...noFix };
}

@Injectable()
export class ClickHouseStates {
  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(ClickHouseClient) private readonly ch: ClickHouseClient,
  ) {}

  /** `StateStore.getMany`-тай ижил гэрээ: дараалал нь `unitIds`-тай ижил, мэдээгүй unit → хоосон. */
  async getMany(tenantId: string, unitIds: readonly string[]): Promise<RawState[]> {
    if (unitIds.length === 0) return [];
    let rows: Row[];
    try {
      rows = await this.ch.query(
        SQL,
        {
          tenant: tenantId,
          units: `[${unitIds.map((id) => `'${id}'`).join(',')}]`,
          lookback: String(this.env.CLICKHOUSE_STATE_LOOKBACK_DAYS),
        },
        Row,
      );
    } catch (err) {
      if (err instanceof ClickHouseUnavailableError) throw new StateUnavailableError({ cause: err.cause });
      throw err;
    }
    const byId = new Map<string, RawState>(rows.map((r) => [r.id, rowToRaw(r)]));
    return unitIds.map((id) => byId.get(id) ?? { pos: null, seenMs: null });
  }
}
