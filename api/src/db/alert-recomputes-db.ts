import { Pool } from 'pg';
import { z } from 'zod';
import { type RuleInput } from '../alerts/rule-schema';
import { type GeofenceShape, toShape } from '../alerts/zones';
import { SENSOR_KINDS, type SensorFormula, type SensorKind } from '../sensors/sensor';
import { SensorRow } from '../reports/sensor-table';
import type { ReportsDbOptions } from './reports-db';

const ZoneRow = z.object({
  kind: z.enum(['polygon', 'circle', 'corridor']),
  geometry: z.object({ type: z.string(), coordinates: z.unknown() }),
  radius_m: z.number().nullable(),
  width_m: z.number().nullable(),
});
const Job = z.object({
  tenant_id: z.string(),
  id: z.string(),
  attempt: z.number(),
  rule_id: z.string(),
  // Хадгалахдаа API шалгасан хувилбар.
  rule: z.custom<RuleInput>((v) => typeof v === 'object' && v !== null && 'conditions' in v),
  timezone: z.string(),
  from_at: z.date(),
  to_at: z.date(),
  zones: z.array(ZoneRow.transform((z): GeofenceShape => toShape(z))),
  units: z.array(z.object({ id: z.string(), ignition: z.boolean() })),
});
export type RecomputeJob = z.infer<typeof Job>;
export interface RecomputeSensor extends SensorFormula {
  name: string;
  kind: SensorKind;
  unit: string;
}
/** `app.apply_alert_recompute`-ийн мөр. */
export interface RecomputedAlert {
  id: string;
  start: string;
  fired: string;
  end: string | null;
  lat: number | null;
  lon: number | null;
  max: number | null;
  sensors: { name: string; kind: (typeof SENSOR_KINDS)[number]; unit: string; op: 'above' | 'below'; limit: number; value: number }[] | null;
}
export type Applied = 'ok' | 'stale' | 'rule_changed';

/** Дүрмийг дахин тооцох дараалал (M02): `gps_reports`-д зөвшөөрсөн функцээр л. Тайлангийн холболтоос тусдаа. */
export class AlertRecomputesDb {
  readonly #pool: Pool;

  constructor(o: ReportsDbOptions, onIdleError: (code: string) => void) {
    this.#pool = new Pool({
      connectionString: o.connectionString,
      max: 2,
      connectionTimeoutMillis: o.connectTimeoutMs,
      idleTimeoutMillis: 30_000,
      statement_timeout: o.statementTimeoutMs,
      query_timeout: o.statementTimeoutMs + 5_000,
      application_name: 'nomada-alert-recompute',
    });
    this.#pool.on('error', (err: Error & { code?: string }) => {
      onIdleError(err.code ?? 'unknown');
    });
  }

  async claim(): Promise<RecomputeJob | null> {
    const { rows } = await this.#pool.query('SELECT * FROM app.claim_alert_recompute()');
    return rows[0] === undefined ? null : Job.parse(rows[0]);
  }
  async sensors(j: RecomputeJob, unitId: string, names: string[]): Promise<RecomputeSensor[]> {
    const { rows } = await this.#pool.query('SELECT * FROM app.alert_recompute_sensors($1, $2, $3, $4, $5)', [
      j.tenant_id, j.id, j.attempt, unitId, names,
    ]);
    return rows.map((r) => SensorRow.parse(r));
  }
  /** false — цуцлагдсан эсвэл өөр процесс авсан. */
  async progress(j: RecomputeJob, done: number): Promise<boolean> {
    const { rows } = await this.#pool.query<{ ok: boolean }>('SELECT app.alert_recompute_progress($1, $2, $3, $4) AS ok', [
      j.tenant_id, j.id, j.attempt, done,
    ]);
    return rows[0]?.ok ?? false;
  }
  async apply(j: RecomputeJob, unitId: string, alerts: readonly RecomputedAlert[]): Promise<Applied> {
    const { rows } = await this.#pool.query<{ r: Applied }>('SELECT app.apply_alert_recompute($1, $2, $3, $4, $5) AS r', [
      j.tenant_id, j.id, j.attempt, unitId, JSON.stringify(alerts),
    ]);
    return rows[0]?.r ?? 'stale';
  }
  async finish(j: RecomputeJob, error: string | null, retry: boolean): Promise<string> {
    const { rows } = await this.#pool.query<{ r: string }>('SELECT app.finish_alert_recompute($1, $2, $3, $4, $5) AS r', [
      j.tenant_id, j.id, j.attempt, error, retry,
    ]);
    return rows[0]?.r ?? 'stale';
  }
  async backlog(): Promise<{ pending: number; oldest_s: number }> {
    const { rows } = await this.#pool.query<{ pending: number; oldest_s: number }>('SELECT * FROM app.alert_recompute_backlog()');
    return rows[0] ?? { pending: 0, oldest_s: 0 };
  }
  close(): Promise<void> {
    return this.#pool.end();
  }
}
