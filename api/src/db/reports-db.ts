import type { UnitDay, UsageJob } from '../reports/unit-usage';
import { Pool } from 'pg';
import { z } from 'zod';
import { toShape } from '../alerts/zones';
import { Measures, METRIC } from '../common/measures';
import { type Language, LANGUAGES } from '../i18n/t';
import type { AssignmentRow, ChatRow } from '../reports/driver-tables';
import type { ReportResult } from '../reports/result';
import { RouteRow } from '../reports/route-tables';
import { type ReportSensor, SensorRow } from '../reports/sensor-table';
import type { ReportZone } from '../reports/signals';
import type { MessageRow, UsageDay } from '../usage/usage-collector';
import { type AlertRow, TABLES } from '../reports/tables';
import { assertSafeFunctionLogin } from './platform-login';

export interface ReportsDbOptions {
  connectionString: string;
  role: string;
  connectTimeoutMs: number;
  statementTimeoutMs: number;
}

const Job = z.object({
  tenant_id: z.string(),
  id: z.string(),
  attempt: z.number(),
  tenant_name: z.string(),
  tables: z.array(z.enum(TABLES)),
  scope_label: z.string(),
  from_date: z.string(),
  to_date: z.string(),
  timezone: z.string(),
  created_at: z.date(),
  units: z.array(z.object({ id: z.string(), name: z.string(), plate: z.string().nullable(), ignition: z.boolean(), stop_min: z.number(), stop_speed: z.number() })),
  units_hidden: z.number(),
});
/** `report_runs.options`. Хуучин мөрд хоосон. */
export const ReportOptions = z.object({
  name: z.string().optional(),
  speed_limit_kmh: z.number().default(80),
  idle_fuel_lph: z.number().nullish(),
  fuel_price: z.number().nullish(),
  geofence_ids: z.array(z.string()).default([]),
});
/** `language`, `measures` — захиалагчийн хэл, нэгж, эхлэх үед нь (ADR-0032, ADR-0035). */
export type ReportJob = z.infer<typeof Job> & { options: z.infer<typeof ReportOptions>; language: Language; measures: Measures };
const CONTEXT = 'SELECT app.report_options($1, $2, $3) AS o, app.report_language($1, $2, $3) AS l, app.report_measures($1, $2, $3) AS m';
/** Эх өгөгдлийг уншиж чадсангүй: түр саатал, дахин оролдоно. */
export class ReportsDbUnavailableError extends Error {}
const ZoneRow = z.object({
  name: z.string(),
  kind: z.enum(['polygon', 'circle', 'corridor']),
  geometry: z.object({ type: z.string(), coordinates: z.unknown() }),
  radius_m: z.number().nullable(),
  width_m: z.number().nullable(),
});
export type Finish = { ok: true; result: ReportResult; keys: string[] } | { ok: false; error: string; retry: boolean };

/** `reports` процессын сан (ADR-0020 §3): `gps_reports`-д зөвшөөрсөн функцээс өөр эрхгүй. */
export class ReportsDb {
  readonly #pool: Pool;
  readonly #role: string;

  constructor(o: ReportsDbOptions, onIdleError: (code: string) => void) {
    this.#role = o.role;
    this.#pool = new Pool({
      connectionString: o.connectionString,
      max: 4,
      connectionTimeoutMillis: o.connectTimeoutMs,
      idleTimeoutMillis: 30_000,
      statement_timeout: o.statementTimeoutMs,
      query_timeout: o.statementTimeoutMs + 5_000,
      application_name: 'nomada-reports',
    });
    this.#pool.on('error', (err: Error & { code?: string }) => {
      onIdleError(err.code ?? 'unknown');
    });
  }

  assertSafe(): Promise<void> {
    return assertSafeFunctionLogin(this.#pool, this.#role, 'Reports');
  }

  async claim(): Promise<ReportJob | null> {
    const { rows } = await this.#pool.query('SELECT * FROM app.claim_report_run()');
    if (rows[0] === undefined) return null;
    const job = Job.parse(rows[0]);
    const o = await this.#pool.query<{ o: unknown; l: unknown; m: unknown }>(CONTEXT, [job.tenant_id, job.id, job.attempt]);
    return { ...job, options: ReportOptions.parse(o.rows[0]?.o ?? {}), language: z.enum(LANGUAGES).catch('mn').parse(o.rows[0]?.l), measures: Measures.catch(METRIC).parse(o.rows[0]?.m) };
  }

  async zones(j: ReportJob): Promise<ReportZone[]> {
    const rows = await this.#read('SELECT * FROM app.report_geofences($1, $2, $3)', [j.tenant_id, j.id, j.attempt]);
    return rows.map((r) => {
      const z = ZoneRow.parse(r);
      return { ...toShape(z), name: z.name };
    });
  }

  async alerts(j: ReportJob, unitId: string, from: number, to: number, limit: number): Promise<AlertRow[]> {
    const rows = (await this.#read('SELECT * FROM app.report_alerts($1, $2, $3, $4, $5, $6, $7)', [
      j.tenant_id, j.id, j.attempt, unitId, new Date(from), new Date(to), limit,
    ])) as {
      rule_name: string; severity: string; started_at: Date; ended_at: Date | null; max_speed_kmh: number | null;
      latitude: number; longitude: number; acknowledged_at: Date | null; acknowledged_by: string | null;
    }[];
    return rows.map((r) => ({
      rule: r.rule_name,
      severity: r.severity,
      start: r.started_at.getTime(),
      end: r.ended_at?.getTime() ?? null,
      maxSpeed: r.max_speed_kmh,
      lat: r.latitude,
      lon: r.longitude,
      acknowledgedAt: r.acknowledged_at?.getTime() ?? null,
      acknowledgedBy: r.acknowledged_by,
    }));
  }

  async routes(j: ReportJob, unitId: string): Promise<RouteRow[]> {
    const rows = (await this.#read('SELECT r FROM app.report_routes($1, $2, $3, $4) r', [j.tenant_id, j.id, j.attempt, unitId])) as { r: unknown }[];
    return rows.map((x) => RouteRow.parse(x.r));
  }

  async sensors(j: ReportJob, unitId: string): Promise<ReportSensor[]> {
    const rows = await this.#read('SELECT * FROM app.report_sensors($1, $2, $3, $4)', [j.tenant_id, j.id, j.attempt, unitId]);
    return rows.map((r) => SensorRow.parse(r));
  }

  async addresses(lat: number[], lon: number[]): Promise<(string | null)[]> {
    const rows = (await this.#read('SELECT a FROM app.report_addresses($1, $2) a', [lat, lon])) as { a: string | null }[];
    return rows.map((r) => r.a);
  }

  async assignments(j: ReportJob, unitId: string, from: number, to: number): Promise<AssignmentRow[]> {
    const rows = (await this.#read('SELECT * FROM app.report_shifts($1, $2, $3, $4, $5, $6)', [
      j.tenant_id, j.id, j.attempt, unitId, new Date(from), new Date(to),
    ])) as { driver_id: string; driver: string; started_at: Date; ended_at: Date | null; source: string }[];
    return rows.map((r) => ({ driver_id: r.driver_id, driver: r.driver, start: r.started_at.getTime(), end: r.ended_at?.getTime() ?? null, source: r.source }));
  }

  async chat(j: ReportJob, unitId: string, from: number, to: number, limit: number): Promise<ChatRow[]> {
    const rows = (await this.#read('SELECT * FROM app.report_chat($1, $2, $3, $4, $5, $6, $7)', [
      j.tenant_id, j.id, j.attempt, unitId, new Date(from), new Date(to), limit,
    ])) as {
      driver: string; written_at: Date; received_at: Date; sender: 'driver' | 'staff'; author: string | null; body: string | null;
      file_name: string | null; order_number: string | null; seen: boolean;
    }[];
    return rows.map((r) => ({
      driver: r.driver, written: r.written_at.getTime(), received: r.received_at.getTime(), sender: r.sender, author: r.author,
      body: r.body, file: r.file_name, order: r.order_number === null ? null : Number(r.order_number), seen: r.seen,
    }));
  }

  async #read(sql: string, params: unknown[]): Promise<unknown[]> {
    try {
      return (await this.#pool.query<Record<string, unknown>>(sql, params)).rows;
    } catch (err) {
      throw new ReportsDbUnavailableError('тайлангийн эх өгөгдөл уншсангүй', { cause: err });
    }
  }

  /** false — цуцлагдсан эсвэл өөр процесс авсан. */
  async progress(j: ReportJob, done: number): Promise<boolean> {
    const { rows } = await this.#pool.query<{ ok: boolean }>('SELECT app.report_progress($1, $2, $3, $4) AS ok', [
      j.tenant_id, j.id, j.attempt, done,
    ]);
    return rows[0]?.ok ?? false;
  }

  async finish(j: ReportJob, f: Finish): Promise<string> {
    const { rows } = await this.#pool.query<{ r: string }>('SELECT app.finish_report_run($1, $2, $3, $4, $5, $6, $7) AS r', [
      j.tenant_id, j.id, j.attempt,
      ...(f.ok ? [JSON.stringify(f.result), f.keys, null, false] : [null, null, f.error, f.retry]),
    ]);
    return rows[0]?.r ?? 'stale';
  }

  async expired(limit: number): Promise<{ tenant_id: string; id: string; object_keys: string[] }[]> {
    const { rows } = await this.#pool.query<{ tenant_id: string; id: string; object_keys: string[] }>(
      'SELECT * FROM app.expired_report_runs($1)', [limit],
    );
    return rows;
  }
  async remove(tenantId: string, id: string): Promise<void> {
    await this.#pool.query('SELECT app.delete_report_run($1, $2)', [tenantId, id]);
  }

  /** Цаг нь болсон хуваариудыг дараалалд нэмнэ. Буцаах: боловсруулсан хуваарийн тоо. */
  async enqueueDue(limit: number): Promise<number> {
    const { rows } = await this.#pool.query<{ n: number }>('SELECT app.enqueue_due_reports($1) AS n', [limit]);
    return rows[0]?.n ?? 0;
  }

  /** Төлбөрийн шинэ сарыг нээнэ (ADR-0024): давтан дуудахад нэмэхгүй. Буцаах: нэмсэн машин-сарын тоо. */
  async openBillingMonth(): Promise<number> {
    const { rows } = await this.#pool.query<{ n: number }>('SELECT app.open_billing_month() AS n');
    return rows[0]?.n ?? 0;
  }

  /**
   * Сарын нэхэмжлэлийн ноорог (ADR-0024 §4): шинээр үүсгэнэ, машин, модуль өөрчлөгдсөнийг шинэчилнэ. Байгууллага бүр тусдаа
   * transaction: том парк бусдыгаа хүлээлгэхгүй. Буцаах: өөрчлөгдсөн, алдаа гарсан байгууллагын тоо.
   */
  async openInvoices(): Promise<{ changed: number; failed: number }> {
    let after: string | null = null;
    let changed = 0;
    let failed = 0;
    for (;;) {
      const { rows }: { rows: { last_id: string | null; changed: number; failed: number }[] } = await this.#pool.query(
        'SELECT last_id::text, changed, failed FROM app.open_invoice_drafts($1, 1)', [after],
      );
      after = rows[0]?.last_id ?? null;
      if (after === null) return { changed, failed };
      changed += rows[0]?.changed ?? 0;
      failed += rows[0]?.failed ?? 0;
    }
  }

  /** Төлөх хугацааны сануулгыг дараалалд нэмнэ. `notify` процесс илгээнэ. */
  async queueInvoiceReminders(): Promise<number> {
    const { rows } = await this.#pool.query<{ n: number }>('SELECT app.queue_invoice_reminders() AS n');
    return rows[0]?.n ?? 0;
  }

  /** Машины баримтын хугацааны сануулга: байгууллага бүрд өдөрт нэг удаа, өглөөний 8-аас. `notify` илгээнэ. */
  async queueDocumentReminders(): Promise<number> {
    const { rows } = await this.#pool.query<{ n: number }>('SELECT app.queue_document_reminders() AS n');
    return rows[0]?.n ?? 0;
  }

  /** Засварын сануулга (ADR-0053): байгууллага бүрд өдөрт нэг удаа, өглөөний 8-аас. */
  async queueMaintenanceReminders(): Promise<number> {
    const { rows } = await this.#pool.query<{ n: number }>('SELECT app.queue_maintenance_reminders() AS n');
    return rows[0]?.n ?? 0;
  }

  /** Гүйлт, мото цагийг нь тооцох дараагийн машин. */
  async unitUsageDue(skip: readonly string[]): Promise<UsageJob | null> {
    return (await this.#pool.query<UsageJob>('SELECT * FROM app.unit_usage_due($1::uuid[])', [skip])).rows[0] ?? null;
  }

  async saveUnitUsage(j: UsageJob, days: readonly UnitDay[]): Promise<void> {
    await this.#pool.query('SELECT app.save_unit_usage($1, $2, $3, $4, $5)', [j.tenant_id, j.unit_id, j.from_day, j.to_day, JSON.stringify(days)]);
  }

  /** Өглөөний мэдээний цаг нь болсон хүнтэй байгууллагууд (ADR-0050). */
  async briefTenants(): Promise<string[]> {
    return (await this.#pool.query<{ t: string }>('SELECT tenant_id::text AS t FROM app.morning_brief_tenants()')).rows.map((r) => r.t);
  }

  async queueBriefs(tenant: string, heard: string[] | null): Promise<number> {
    const { rows } = await this.#pool.query<{ n: number }>('SELECT app.queue_morning_briefs($1, $2::uuid[]) AS n', [tenant, heard]);
    return rows[0]?.n ?? 0;
  }

  /** Хэрэглээг (дахин) тооцох өдрүүд, эртнээс нь (M09). */
  async usageDays(): Promise<UsageDay[]> {
    return (await this.#pool.query<UsageDay>('SELECT day::text, from_at, to_at FROM app.usage_days()')).rows;
  }

  /** Нэг өдрийн хэрэглээг бичнэ. Буцаах: хэрэглээтэй байгууллагын тоо. */
  async saveUsage(day: string, messages: MessageRow[]): Promise<number> {
    const { rows } = await this.#pool.query<{ n: number }>('SELECT app.save_tenant_usage($1, $2) AS n', [day, JSON.stringify(messages)]);
    return rows[0]?.n ?? 0;
  }

  async backlog(): Promise<{ queued: number; running: number; oldest_s: number; schedule_lag_s: number }> {
    const { rows } = await this.#pool.query<{ queued: number; running: number; oldest_s: number; schedule_lag_s: number }>(
      `SELECT queued::int AS queued, running::int AS running, oldest_s, app.report_schedule_lag() AS schedule_lag_s
         FROM app.report_backlog()`,
    );
    return rows[0] ?? { queued: 0, running: 0, oldest_s: 0, schedule_lag_s: 0 };
  }

  close(): Promise<void> {
    return this.#pool.end();
  }
}
