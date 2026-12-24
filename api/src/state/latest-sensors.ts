// Мэдрэгчийн сүүлийн утга (M05, ADR-0025 §3): тохиргоо PostgreSQL-ээс, түүхий утга Valkey-ээс, тооцоо энд.
import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { ClickHouseClient, ClickHouseUnavailableError, escapeParam } from '../clickhouse/clickhouse-client';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import type { TenantTx } from '../db/with-tenant';
import { type Calibration, latestValue, type Reading, type Readings, type SensorKind, type Source } from '../sensors/sensor';
import { StateStore, StateUnavailableError } from './state-store';

export interface SensorValue {
  name: string;
  kind: SensorKind;
  /** null: сүүлийн хэмжилт зөв хүрээнээс гадуур. */
  value: number | null;
  unit: string | null;
  position: number;
  /** Хэмжсэн цаг. */
  updated_at: string;
}
export type SensorValues = Record<string, SensorValue>;

export interface ShownSensor {
  id: string;
  unit_id: string;
  name: string;
  kind: SensorKind;
  unit: string;
  sources: Source[];
  only_ignition_on: boolean;
  calibrations: Calibration[];
  position: number;
}

const SHOWN_SQL = `SELECT id::text AS id, unit_id::text AS unit_id, name, kind, unit, sources, only_ignition_on, calibrations, position
    FROM unit_sensors WHERE tenant_id = $1 AND unit_id = ANY($2::uuid[]) AND show ORDER BY unit_id, position, created_at, id`;

// Valkey-д алга (шинэ хувилбар гарсны дараа мессеж ирээгүй, эсвэл Valkey дахин эхэлсэн) үеийн нэг машины утга.
const LAST_SQL = `SELECT param, ifNull(ignition, true) AS run, toUnixTimestamp64Milli(max(device_time)) AS ms,
    argMax(if(mapContains(params_float, param), params_float[param], toFloat64(params_int[param])), (device_time, dedupe_hash)) AS value
  FROM positions ARRAY JOIN JSONExtract({names:String}, 'Array(String)') AS param
 WHERE tenant_id = {tenant:UUID} AND unit_id = {unit:UUID}
   AND device_time >= now64(3) - toIntervalDay({lookback:UInt16}) AND device_time < now() + INTERVAL 1 DAY
   AND (mapContains(params_float, param) OR mapContains(params_int, param))
 GROUP BY param, run FORMAT JSONEachRow`;
const LastRow = z.object({ param: z.string(), run: z.boolean(), ms: z.coerce.number(), value: z.coerce.number() });

/** `<мс>:<тоо>` (stream ValkeySink). Танигдахгүй бол байхгүйтэй адил. */
export function parseReading(raw: string | null | undefined): Reading | null {
  const m = /^(\d{1,15}):(.+)$/.exec(raw ?? '');
  const value = Number(m?.[2]);
  return m && Number.isFinite(value) ? { ms: Number(m[1]), value } : null;
}

const unavailable = (err: unknown): false => {
  if (err instanceof StateUnavailableError) return false;
  throw err;
};
const paramsOf = (sensors: readonly ShownSensor[]): string[] => [...new Set(sensors.flatMap((s) => s.sources.map((x) => x.param)))];

function compute(sensors: readonly ShownSensor[], got: ReadonlyMap<string, Readings>, ignitionKnown: boolean): SensorValues {
  const out: SensorValues = {};
  for (const s of sensors) {
    const last = latestValue(s, (p) => got.get(p), ignitionKnown);
    if (last) {
      out[s.id] = {
        name: s.name,
        kind: s.kind,
        value: last.value,
        unit: s.unit || null,
        position: s.position,
        updated_at: new Date(last.ms).toISOString(),
      };
    }
  }
  return out;
}

@Injectable()
export class LatestSensors {
  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(StateStore) private readonly store: StateStore,
    @Inject(ClickHouseClient) private readonly ch: ClickHouseClient,
  ) {}

  private readonly log = new Logger(LatestSensors.name);

  /** Самбарт харуулах мэдрэгчүүд. `unitIds` ACL-ээр шүүгдсэн байна. */
  static async shown(tx: TenantTx, tenantId: string, unitIds: readonly string[]): Promise<ShownSensor[]> {
    return unitIds.length === 0 ? [] : tx.query<ShownSensor>(SHOWN_SQL, [tenantId, unitIds]);
  }

  /**
   * Машин бүрийн утгууд. Буцаасан Map-д алга машин = утга одоогоор мэдэгдэхгүй (Valkey унтарсан, эсвэл хараахан
   * бичигдээгүй): «мэдрэгчгүй» гэсэн үг биш.
   */
  async forUnits(tenantId: string, sensors: readonly ShownSensor[], ignitionKnown: (unitId: string) => boolean): Promise<Map<string, SensorValues>> {
    const byUnit = new Map<string, ShownSensor[]>();
    for (const s of sensors) byUnit.set(s.unit_id, [...(byUnit.get(s.unit_id) ?? []), s]);
    const wanted = [...byUnit].map(([unitId, own]) => {
      const params = paramsOf(own);
      return { unitId, own, params, fields: params.flatMap((p) => [`1${p}`, `0${p}`]) };
    });
    const out = new Map<string, SensorValues>();
    let rows: (string | null)[][];
    try {
      rows = await this.store.getParams(tenantId, wanted);
    } catch (err) {
      if (err instanceof StateUnavailableError) return out;
      throw err;
    }
    wanted.forEach((w, i) => {
      const row = rows[i] ?? [];
      if (row.every((v) => v === null)) return;
      const got = new Map(w.params.map((p, k) => [p, { on: parseReading(row[2 * k]), off: parseReading(row[2 * k + 1]) }]));
      out.set(w.unitId, compute(w.own, got, ignitionKnown(w.unitId)));
    });
    return out;
  }

  /** Нэг машин: Valkey-д алга бол ClickHouse-оос. Хоёулаа боломжгүй бол undefined. */
  async forUnit(tenantId: string, unitId: string, sensors: readonly ShownSensor[], ignitionKnown: boolean): Promise<SensorValues | undefined> {
    if (sensors.length === 0) return {};
    const live = (await this.forUnits(tenantId, sensors, () => ignitionKnown)).get(unitId);
    if (live) return live;
    // Машин мессеж илгээдэг ч энэ параметр ирдэггүй: самбар нээлттэй бүрд олон хоногийн түүх уншихгүй.
    if (await this.store.hasParams(tenantId, unitId).catch(unavailable)) return {};
    try {
      const rows = await this.ch.query(
        LAST_SQL,
        {
          tenant: tenantId,
          unit: unitId,
          lookback: String(this.env.CLICKHOUSE_STATE_LOOKBACK_DAYS),
          names: escapeParam(JSON.stringify(paramsOf(sensors))),
        },
        LastRow,
      );
      const got = new Map<string, Readings>();
      for (const r of rows) got.set(r.param, { ...(got.get(r.param) ?? { on: null, off: null }), [r.run ? 'on' : 'off']: { ms: r.ms, value: r.value } });
      return compute(sensors, got, ignitionKnown);
    } catch (err) {
      if (!(err instanceof ClickHouseUnavailableError)) throw err;
      this.log.warn(`Мэдрэгчийн сүүлийн утга алга: ${(err.cause as Error | undefined)?.message ?? err.message}`);
      return undefined;
    }
  }
}
