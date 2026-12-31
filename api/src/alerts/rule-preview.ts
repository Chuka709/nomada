// Дүрмийг хадгалахын өмнө сүүлийн 7 хоногийн түүхээр туршина (ADR-0019 §3): хэдэн анхааруулга гарах байсан.
// Юу ч хадгалахгүй. Ачааллыг машины тоо, цэгийн тоо, зэрэг ажиллах тоогоор хязгаарлана; хязгаарт хүрвэл хэдэн машинаар
// тооцсоныг хариунд хэлнэ.
import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  UnprocessableEntityException,
} from '@nestjs/common';
import { z } from 'zod';
import type { Principal } from '../auth/principal';
import { ClickHouseClient, ClickHouseUnavailableError } from '../clickhouse/clickhouse-client';
import { historyError } from '../history/history-error';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { type Episode, evaluateSteps, type Point, usesSignals } from './evaluate';
import { readRulePoints, SPAN } from './rule-points';
import type { RuleLogic } from './rule-schema';
import { type ThresholdAxis, thresholdAxis, withThreshold } from './rule-thresholds';
import type { SensorFormula } from '../sensors/sensor';
import { unblocked } from './unblocked';
import { type GeofenceShape, toShape } from './zones';

const DAYS = 7;
const SAMPLE_UNITS = 200;
const MAX_UNITS = 50;
const MAX_POINTS = 300_000;
const MAX_ZONES = 1000;
const EXAMPLES = 50;
const PARALLEL = 4;
/** Вэбийн proxy 10 секундэд таслана: түүнээс өмнө ойлгомжтой хариу өгнө. */
const MAX_WORK_MS = 8_000;
/** Босгоны харьцуулалт энэ хугацаанаас хэтэрвэл түүнийг л орхино, туршилтын дүн хэвээр. */
const MAX_ADVICE_MS = 6_000;

// Харагдах машинаас дүрмийн хүрээнд орох нь; олон бол id-ийн hash-аар тогтмол түүвэр.
// $7: дүрмийн мэдрэгчийн нэрс, $8: дүрэм биелж болохын тулд машинд хэд нь байх ёстой. Биелж болох машин түрүүлж түүвэрт орно.
const UNITS_SQL = `WITH RECURSIVE g AS (
    SELECT id FROM unit_groups WHERE tenant_id = $1 AND id = ANY($4::uuid[])
    UNION
    SELECT c.id FROM unit_groups c JOIN g ON c.parent_id = g.id WHERE c.tenant_id = $1
  )
  SELECT u.id::text AS id, u.name, u.ignition_sensor <> 'none' AS ignition, count(*) OVER ()::int AS total,
         s.n >= $8 AS fit, count(*) FILTER (WHERE s.n < cardinality($7::text[])) OVER ()::int AS without_sensor
    FROM app.visible_unit_ids($2) v JOIN units u ON u.tenant_id = $1 AND u.id = v.unit_id
         CROSS JOIN LATERAL (SELECT count(*) AS n FROM unit_sensors x
                              WHERE x.tenant_id = $1 AND x.unit_id = u.id AND lower(x.name) = ANY($7::text[])) s
   WHERE $5::boolean OR u.id = ANY($3::uuid[]) OR EXISTS (
           SELECT 1 FROM unit_group_members m JOIN g ON g.id = m.group_id WHERE m.tenant_id = $1 AND m.unit_id = u.id)
   ORDER BY s.n >= $8 DESC, md5(u.id::text)
   LIMIT $6`;
const ZONES_SQL = `SELECT f.kind, ST_AsGeoJSON(f.geometry, 7)::json AS geometry, f.radius_m, f.width_m
    FROM geofences f
   WHERE f.tenant_id = $1 AND (f.id = ANY($2::uuid[]) OR EXISTS (
           SELECT 1 FROM geofence_group_members m
            WHERE m.tenant_id = $1 AND m.geofence_id = f.id AND m.group_id = ANY($3::uuid[])))
   LIMIT $4`;
// Мэдрэгчийн нөхцөл бүрд машин тус бүрийн ижил нэртэй мэдрэгч (stream-ийн RuleBook.sensor-той ижил).
const SENSORS_SQL = `SELECT unit_id::text AS unit_id, lower(name) AS name, kind = 'digital' AS digital, sources, only_ignition_on, calibrations
    FROM unit_sensors WHERE tenant_id = $1 AND unit_id = ANY($2::uuid[]) AND lower(name) = ANY($3::text[])`;
const TZ_SQL = 'SELECT timezone FROM tenants WHERE id = $1';

const COUNT_SQL = `SELECT unit_id AS id, count() AS n FROM positions
 WHERE ${SPAN} AND unit_id IN {units:Array(UUID)}
 GROUP BY unit_id FORMAT JSONEachRow`;
const CountRow = z.object({ id: z.string(), n: z.coerce.number() });

interface SensorRow extends SensorFormula {
  unit_id: string;
  name: string;
  digital: boolean;
}
interface UnitRow {
  id: string;
  name: string;
  ignition: boolean;
  total: number;
  /** Мэдрэгчээрээ дүрэм биелж болох машин. */
  fit: boolean;
  without_sensor: number;
}

interface Thresholds {
  kind: ThresholdAxis['kind'];
  /** Хязгаар нь аль нөхцөлийнх (`conditions`-ийн дугаар). null: `min_duration_s`. */
  condition: number | null;
  current: number;
  options: { value: number; alerts: number }[];
}
class OutOfTime extends Error {}

/** Одоогийн хязгаарын тоо нь туршилтын дүн өөрөө. Амжихгүй бол null: дутуу харьцуулалт төөрөгдүүлнэ. */
async function compare(axis: ThresholdAxis, alerts: number, count: (value: number) => Promise<number>): Promise<Thresholds | null> {
  const { kind, condition, current, values } = axis;
  const options: Thresholds['options'] = [];
  try {
    for (const value of values) options.push({ value, alerts: value === current ? alerts : await count(value) });
  } catch (err) {
    if (err instanceof OutOfTime) return null;
    throw err;
  }
  return { kind, condition, current, options };
}

export interface PreviewView {
  from: string;
  to: string;
  /** Дүрмийн хүрээнд орох (хэрэглэгчид харагдах) машин. */
  units_total: number;
  /** Үүнээс түүхээр нь тооцсон. */
  units_checked: number;
  /** Асаалтын нөхцөлтэй дүрэм ажиллахгүй (мэдрэгчгүй) машин, тооцсон машинаас. */
  units_without_ignition: number;
  /** Дүрмийн мэдрэгчүүдийн аль нэг нь байхгүй машин, хүрээнд орох бүхнээс. */
  units_without_sensor: number;
  alerts_total: number;
  /** Ойролцоох хязгаар бүрд гарах байсан анхааруулга, ижил машин, ижил хугацаанд. null: тохирох хязгааргүй эсвэл амжаагүй. */
  thresholds: Thresholds | null;
  units: { unit_id: string; name: string; alerts: number }[];
  /** Хамгийн сүүлийн жишээнүүд. */
  examples: {
    unit_id: string;
    started_at: string;
    notified_at: string;
    ended_at: string | null;
    lat: number | null;
    lon: number | null;
    max_speed_kmh: number | null;
  }[];
}

@Injectable()
export class RulePreview {
  readonly #log = new Logger(RulePreview.name);
  readonly #busy = new Set<string>();

  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ClickHouseClient) private readonly ch: ClickHouseClient,
  ) {}

  async run(p: Principal, rule: RuleLogic, check: (tx: TenantTx) => Promise<void>): Promise<PreviewView> {
    // Нэг байгууллага нэг дор олон турших нь бусдын хариуг удаашруулна.
    if (this.#busy.has(p.tenantId) || this.#busy.size >= PARALLEL) {
      throw new HttpException('Өөр туршилт явагдаж байна. Хэдэн секундийн дараа дахин оролдоно уу', HttpStatus.TOO_MANY_REQUESTS);
    }
    this.#busy.add(p.tenantId);
    try {
      return await this.#run(p, rule, check);
    } catch (err) {
      if (err instanceof ClickHouseUnavailableError) {
        throw historyError(err, this.#log);
      }
      throw err;
    } finally {
      this.#busy.delete(p.tenantId);
    }
  }

  async #run(p: Principal, rule: RuleLogic, check: (tx: TenantTx) => Promise<void>): Promise<PreviewView> {
    const limits = rule.conditions.filter((c) => c.type === 'sensor').map((c) => c.name.toLowerCase());
    const names = [...new Set(limits)];
    // Мэдрэгчгүй машинд нөхцөл хэзээ ч биелэхгүй: «аль нэг» дүрэмд өөр төрлийн нөхцөл байвал л үлдэнэ.
    const need = rule.match === 'all' ? names.length : limits.length === rule.conditions.length ? 1 : 0;
    const { units, zones, timezone, sensors } = await this.db.withTenant(p.tenantId, async (tx) => {
      await check(tx);
      const { all, unit_ids, group_ids } = rule.scope;
      const units = await tx.query<UnitRow>(UNITS_SQL, [p.tenantId, p.userId, unit_ids, group_ids, all, SAMPLE_UNITS, names, need]);
      const [t] = await tx.query<{ timezone: string }>(TZ_SQL, [p.tenantId]);
      if (!t) throw new Error('tenant олдсонгүй');
      const rows = limits.length === 0 ? [] : await tx.query<SensorRow>(SENSORS_SQL, [p.tenantId, units.map((u) => u.id), names]);
      const sensors = new Map(rows.map((s) => [`${s.unit_id} ${s.name}`, s] as const));
      return { sensors, units, zones: await this.#zones(tx, p.tenantId, rule), timezone: t.timezone };
    });

    const to = Date.now();
    const from = to - DAYS * 86_400_000;
    const params = { tenant: p.tenantId, from: String(from), to: String(to), signals: String(usesSignals(rule)) };
    const counts = new Map(
      units.length === 0
        ? []
        : (await this.ch.query(COUNT_SQL, { ...params, units: `[${units.map((u) => `'${u.id}'`).join(',')}]` }, CountRow)).map(
            (r) => [r.id, r.n] as const,
          ),
    );
    const picked: UnitRow[] = [];
    let budget = MAX_POINTS;
    for (const u of units) {
      const n = counts.get(u.id) ?? 0;
      if (!u.fit || n === 0 || n > budget) continue;
      if (picked.length === MAX_UNITS) break;
      picked.push(u);
      budget -= n;
    }

    const usesTowing = rule.conditions.some((c) => c.type === 'towing');
    const usesIgnition = usesTowing || rule.conditions.some((c) => c.type === 'ignition');
    const started = Date.now();
    const deadline = started + MAX_WORK_MS;
    const inTime = (): void => {
      if (Date.now() > deadline) {
        throw new UnprocessableEntityException('Туршихад хэт их тооцоо шаардлаа. Цөөн машин эсвэл цөөн геозон сонгоно уу');
      }
    };
    const found: { unit: UnitRow; hasIgnition: boolean; points: Point[]; episodes: Episode[] }[] = [];
    const queue = [...picked];
    const worker = async (): Promise<void> => {
      for (let u = queue.shift(); u; u = queue.shift()) {
        const own = limits.map((name) => sensors.get(`${u.id} ${name}`));
        const points = await readRulePoints(this.ch, { ...params, unit: u.id }, own, u.ignition, MAX_POINTS);
        const hasIgnition = points.some((r) => (usesTowing ? r.ign === true : r.ign !== null));
        found.push({ unit: u, hasIgnition, points, episodes: await unblocked(evaluateSteps(points, rule, zones, timezone, to), inTime) });
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    const alerts_total = found.reduce((n, f) => n + f.episodes.length, 0);

    const digital = new Set([...sensors.values()].filter((x) => x.digital).map((x) => x.name));
    const axis = found.length === 0 ? null : thresholdAxis(rule, digital);
    const adviceInTime = (): void => {
      if (Date.now() - started > MAX_ADVICE_MS) throw new OutOfTime();
    };
    const count = async (value: number, a: ThresholdAxis): Promise<number> => {
      const changed = withThreshold(rule, a, value);
      let n = 0;
      for (const f of found) n += (await unblocked(evaluateSteps(f.points, changed, zones, timezone, to), adviceInTime)).length;
      return n;
    };
    const thresholds = axis && (await compare(axis, alerts_total, (v) => count(v, axis)));

    return {
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
      units_total: units[0]?.total ?? 0,
      units_checked: picked.length,
      units_without_ignition: usesIgnition ? found.filter((f) => !f.hasIgnition).length : 0,
      units_without_sensor: units[0]?.without_sensor ?? 0,
      alerts_total,
      thresholds,
      units: found
        .map((f) => ({ unit_id: f.unit.id, name: f.unit.name, alerts: f.episodes.length }))
        .sort((a, b) => b.alerts - a.alerts || a.name.localeCompare(b.name, 'mn')),
      examples: found
        .flatMap((f) => f.episodes.map((e) => ({ unit_id: f.unit.id, e })))
        .sort((a, b) => b.e.fired - a.e.fired)
        .slice(0, EXAMPLES)
        .map(({ unit_id, e }) => ({
          unit_id,
          started_at: new Date(e.start).toISOString(),
          notified_at: new Date(e.fired).toISOString(),
          ended_at: e.end === null ? null : new Date(e.end).toISOString(),
          lat: e.lat,
          lon: e.lon,
          max_speed_kmh: e.maxSpeed === null ? null : Math.round(e.maxSpeed),
        })),
    };
  }

  async #zones(tx: TenantTx, tenantId: string, rule: RuleLogic): Promise<GeofenceShape[]> {
    const c = rule.conditions.find((x) => x.type === 'geofence');
    if (!c) return [];
    const rows = await tx.query<Parameters<typeof toShape>[0]>(ZONES_SQL, [
      tenantId,
      c.geofence_ids,
      c.geofence_group_ids,
      MAX_ZONES + 1,
    ]);
    if (rows.length > MAX_ZONES) {
      throw new UnprocessableEntityException(`Нэг дүрэмд ${String(MAX_ZONES)}-аас ихгүй геозон. Цөөн бүлэг сонгоно уу`);
    }
    return rows.map(toShape);
  }
}
