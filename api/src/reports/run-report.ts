import { type Measures, METRIC, speedText } from '../common/measures';
import type { ReportJob } from '../db/reports-db';
import { MN, type T, translator } from '../i18n/t';
import { csvHead, csvRow, Sheet, workbook } from './files';
import { Addresses } from './addresses';
import { Charts } from './charts';
import { type Period, previousPeriod } from './compare';
import { mapUnit, type MapUnit } from './map-data';
import { PDF_TABLE_ROWS, type PdfTable, renderPdf } from './pdf';
import { fileKey, PAGE_ROWS, pageKey, type ReportResult } from './result';
import { type Bucket, type ReportSensor, SensorCharts, type SensorDays, sensorDays, localSensors } from './sensor-table';
import { ReportRejected } from './rejected';
import type { RouteRow } from './route-tables';
import type { Points } from './segments';
import type { AssignmentRow, ChatRow } from './driver-tables';
import { type ReportZone, visitFinder } from './signals';
import { DriverScores, type HarshEvents, NO_HARSH, scoreText } from './driver-score';
import { idleCostText, idleFuel, withIdleCost } from './idle-cost';
import { type AlertRow, localRow, type ReportUnit, type Row, type TableDef, stopRule, tableDefs, type TableKey, Totals, unitRows, usable } from './tables';
import { addDays, dayStarts, Zone } from './zone';

export class ReportCancelled extends Error {}

export interface ReportIo {
  points(tenantId: string, unitId: string, from: number, to: number, signal: AbortSignal): Promise<Points>;
  /** Байршил нь хүчингүй бичлэгийн цаг, өсөхөөр. */
  badTimes(tenantId: string, unitId: string, from: number, to: number, signal: AbortSignal): Promise<Float64Array>;
  zones(job: ReportJob): Promise<ReportZone[]>;
  alerts(job: ReportJob, unitId: string, from: number, to: number, limit: number): Promise<AlertRow[]>;
  /** Тайлангийн хугацаанд хамаарах маршрутууд, цэгүүдтэй нь. */
  routes(job: ReportJob, unitId: string): Promise<RouteRow[]>;
  /** Хугацаатай огтлолцсон оноолт, цагаар өсөхөөр. */
  assignments(job: ReportJob, unitId: string, from: number, to: number): Promise<AssignmentRow[]>;
  /** Төхөөрөмжийн мэдэгдсэн огцом үйлдэл, цагаар өсөхөөр. */
  harsh(tenantId: string, unitId: string, from: number, to: number, signal: AbortSignal): Promise<HarshEvents>;
  chat(job: ReportJob, unitId: string, from: number, to: number, limit: number): Promise<ChatRow[]>;
  /** Машинд тохируулсан мэдрэгчүүд, дарааллаараа. */
  sensors(job: ReportJob, unitId: string): Promise<ReportSensor[]>;
  sensorBuckets(
    tenantId: string, unitId: string, sensors: readonly ReportSensor[], ignition: boolean, days: readonly number[], signal: AbortSignal,
  ): Promise<Bucket[]>;
  /** Хаяг, оролтын дарааллаар. Мэдэгдэхгүй газар null. */
  addresses(lat: number[], lon: number[]): Promise<(string | null)[]>;
  put(key: string, body: Buffer, contentType: string): Promise<void>;
}
export const MAX_ROWS = 300_000;
const READ_AHEAD = 4;
const PUT_PARALLEL = 8;
const JSON_TYPE = 'application/json';
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Нэг хүснэгт: мөр ирэх бүрд хуудас, XLSX, CSV гурвыг зэрэг бичнэ. */
class TableWriter {
  rows = 0;
  readonly totals: Totals;
  readonly sheet: Sheet;
  /** PDF-д хэвлэх эхний мөрүүд. */
  readonly head: Row[] = [];
  #page: Row[] = [];
  #pages = 0;
  readonly #csv: Buffer[];
  readonly #local: (row: Row) => Row;

  constructor(
    readonly key: TableKey,
    readonly def: TableDef,
    index: number,
    t: T,
    private readonly zone: Zone,
    measures: Measures,
    private readonly putPage: (table: string, page: number, body: Buffer) => Promise<void>,
  ) {
    this.totals = new Totals(def, t);
    this.#local = localRow(def.columns, measures);
    this.sheet = new Sheet(def.title, index, def.columns, zone);
    this.#csv = [Buffer.from(csvHead(def.columns), 'utf8')];
  }

  /** Нийт дүнг хөрвүүлээгүй утгаас: тоймлолтын зөрүү хуримтлагдахгүй. */
  total(): Row | null {
    const row = this.totals.row();
    return row && this.#local(row);
  }
  async add(raw: readonly Row[]): Promise<void> {
    if (raw.length === 0) return;
    for (const r of raw) this.totals.add(r);
    const rows = raw.map(this.#local);
    this.rows += rows.length;
    this.sheet.write(rows);
    this.#csv.push(Buffer.from(rows.map((r) => csvRow(r, this.def.columns, this.zone)).join(''), 'utf8'));
    for (const r of rows) {
      if (this.head.length < PDF_TABLE_ROWS) this.head.push(r);
      this.#page.push(r);
      if (this.#page.length === PAGE_ROWS) await this.#flush();
    }
  }
  /** Хоосон хүснэгт ч нэг хуудастай. */
  async end(): Promise<Buffer> {
    if (this.#page.length > 0 || this.#pages === 0) await this.#flush();
    return Buffer.concat(this.#csv);
  }
  async #flush(): Promise<void> {
    const body = Buffer.from(JSON.stringify(this.#page), 'utf8');
    this.#page = [];
    this.#pages += 1;
    await this.putPage(this.key, this.#pages, body);
  }
}

export interface RunOptions {
  signal: AbortSignal;
  /** Дууссан машины тоо. */
  onProgress: (done: number) => void;
}

/**
 * Нэг тайлан: машин бүрийн цэгийг дарааллаар уншиж (4 урьдчилан), мөр болгож, S3-д бичнэ. Хамгийн ихдээ хэдхэн машины
 * цэг санах ойд байна. `keys` дуудагчийнх: алдаа, цуцлалтын дараа бичсэн объектоо устгана.
 */
export async function runReport(job: ReportJob, io: ReportIo, keys: string[], o: RunOptions): Promise<ReportResult> {
  const zone = new Zone(job.timezone);
  const t = translator(job.language);
  const m = job.measures;
  const defs = tableDefs(t, m);
  const fuel = idleFuel(job.options);
  const costed = fuel && withIdleCost(defs.engine_hours, fuel, t);
  if (costed) defs.engine_hours = costed.def;
  const scope = scopeText(job.scope_label, t);
  const days = dayStarts(zone, job.from_date, job.to_date);
  const from = days[0] ?? 0;
  const to = days.at(-1) ?? 0;
  const puts = new Set<Promise<void>>();
  let failed: unknown;
  const put = async (key: string, body: Buffer, type: string): Promise<void> => {
    while (puts.size >= PUT_PARALLEL) await Promise.race(puts);
    if (failed !== undefined) throw failed as Error;
    keys.push(key);
    const p: Promise<void> = io
      .put(key, body, type)
      .catch((err: unknown) => {
        failed ??= err;
      })
      .finally(() => {
        puts.delete(p);
      });
    puts.add(p);
  };

  const writers = job.tables.map(
    (key, i) =>
      // 1-р хуудас нь «Тайлангийн тухай».
      new TableWriter(key, defs[key], i + 2, t, zone, m, (table, page, body) => put(pageKey(job, table, page), body, JSON_TYPE)),
  );
  const wanted = new Set(job.tables);
  // Зөвхөн сонгосон хүснэгтэд хэрэгтэйг уншина.
  const needBad = wanted.has('connection') || wanted.has('last_data');
  const needRoutes = wanted.has('routes') || wanted.has('route_stops');
  const until = Math.min(to, Date.now());
  const previous = wanted.has('compare') ? previousPeriod(job.from_date, job.to_date) : null;
  const beforeDays = previous ? dayStarts(zone, previous.from, previous.to) : [];
  const beforeFrom = beforeDays[0] ?? 0;
  // Дуусаагүй үеийг бүтэн үетэй биш, өмнөх үеийн ижил мөч хүртэлхтэй харьцуулна.
  const beforeTo = until < to ? Math.min(beforeDays.at(-1) ?? 0, beforeFrom + Math.max(0, until - from)) : (beforeDays.at(-1) ?? 0);
  const readBefore = async (u: ReportUnit): Promise<Row | undefined> => {
    if (!previous || beforeTo <= beforeFrom) return undefined;
    const p = await io.points(job.tenant_id, u.id, beforeFrom, beforeTo, o.signal);
    return unitRows(u, p, zone, beforeDays, new Set(['summary']), {
      speedLimit: 0, visits: () => [], bad: new Float64Array(), alerts: [], routes: [], sensors: [], assignments: [], chat: [], until: beforeTo, t,
    }).summary?.[0];
  };
  const ahead: Promise<[Points, Float64Array, AlertRow[], RouteRow[], SensorDays[], AssignmentRow[], ChatRow[], HarshEvents, Row | undefined]>[] = [];
  const dates = days.slice(1).map((_, i) => addDays(job.from_date, i));
  const charts = new Charts(wanted, dates, t, m);
  const sensorCharts = new SensorCharts(dates);
  const scores = wanted.has('driver_score') ? new DriverScores(job.options.speed_limit_kmh, from, to) : null;
  const readSensors = async (u: ReportUnit): Promise<SensorDays[]> => {
    const sensors = await io.sensors(job, u.id);
    if (sensors.length === 0) return [];
    return localSensors(sensorDays(sensors, await io.sensorBuckets(job.tenant_id, u.id, sensors, u.ignition, days, o.signal)), m, t);
  };
  const addresses = new Addresses((lat, lon) => io.addresses(lat, lon));
  const routes: MapUnit[] = [];
  let empty = 0;
  let total = 0;
  try {
    const visits = visitFinder(wanted.has('geofence_visits') ? await io.zones(job) : []);
    for (let i = 0; i < job.units.length; i++) {
      while (ahead.length < READ_AHEAD) {
        const u = job.units[i + ahead.length];
        if (!u) break;
        const read = Promise.all([
          io.points(job.tenant_id, u.id, from, to, o.signal),
          needBad ? io.badTimes(job.tenant_id, u.id, from, to, o.signal) : new Float64Array(),
          wanted.has('events') ? io.alerts(job, u.id, from, to, MAX_ROWS + 1) : [],
          needRoutes ? io.routes(job, u.id) : [],
          wanted.has('sensors') ? readSensors(u) : [],
          wanted.has('driver_assignments') || scores ? io.assignments(job, u.id, from, to) : [],
          wanted.has('chat') ? io.chat(job, u.id, from, to, MAX_ROWS + 1) : [],
          scores ? io.harsh(job.tenant_id, u.id, from, to, o.signal) : NO_HARSH,
          previous ? readBefore(u) : undefined,
        ]);
        // Энэ амлалтыг хараахан хүлээж аваагүй байхад өөр машины алдаанаас болж зогсож болно.
        read.catch(() => undefined);
        ahead.push(read);
      }
      const data = await ahead.shift();
      const unit = job.units[i];
      if (!data || !unit) break;
      const [points, bad, alerts, plans, sensors, assignments, chat, harsh, before] = data;
      o.signal.throwIfAborted();
      if (points.length === 0) empty += 1;
      const rows = unitRows(unit, points, zone, days, wanted, { speedLimit: job.options.speed_limit_kmh, visits, bad, alerts, routes: plans, sensors, assignments, chat, before, until, t });
      total += Object.values(rows).reduce((n, list) => n + list.length, 0);
      if (total > MAX_ROWS) throw new ReportRejected('too_many_rows');
      await addresses.fill(rows);
      for (const w of writers) {
        const list = rows[w.key] ?? [];
        await w.add(costed && w.key === 'engine_hours' ? list.map(costed.row) : list);
        charts.add(w.key, unit.id, list);
      }
      scores?.add(unit, usable(unit, points), stopRule(unit), assignments, harsh);
      sensorCharts.add(unit.name, sensors);
      const route = mapUnit(unit, points, job.units.length);
      if (route) routes.push(route);
      o.onProgress(i + 1);
      // Тооцоо event loop-ийг түгжихгүй: түрээс сунгах, /healthz хариулна.
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    if (scores) {
      const rows = scores.rows(t);
      if (total + rows.length > MAX_ROWS) throw new ReportRejected('too_many_rows');
      await writers.find((w) => w.key === 'driver_score')?.add(rows);
    }

    const sheets = [];
    const tables: ReportResult['tables'] = [];
    const printed: PdfTable[] = [];
    for (const w of writers) {
      const csv = await w.end();
      await put(fileKey(job, `${w.key}.csv`), csv, 'text/csv; charset=utf-8');
      const totalRow = w.total();
      sheets.push({ name: w.def.title, entry: w.sheet.end(totalRow) });
      tables.push({ key: w.key, title: w.def.title, columns: w.def.columns, rows: w.rows, total: totalRow });
      printed.push(forPrint({ title: w.def.title, columns: w.def.columns, rows: w.head, total: totalRow, count: w.rows }));
    }
    const result: ReportResult = {
      language: job.language,
      measures: m,
      ...(previous ? { previous: { from_date: previous.from, to_date: previous.to } } : {}),
      units: job.units.length,
      units_hidden: job.units_hidden,
      units_without_data: empty,
      tables,
      charts: charts.result(),
      sensor_charts: sensorCharts.list,
      sensor_charts_more: sensorCharts.more,
      map: routes.length > 0,
      pdf: true,
    };
    const info = about(job, result, zone, scope, t);
    if (routes.length > 0) await put(fileKey(job, 'map.json'), Buffer.from(JSON.stringify({ units: routes }), 'utf8'), JSON_TYPE);
    const pdf = await renderPdf(
      { title: job.options.name ?? t('Тайлан#нэг'), subtitle: `${scope} · ${job.from_date} – ${job.to_date} · ${job.tenant_name}`, about: info, charts: result.charts, sensorCharts: result.sensor_charts, tables: printed },
      zone,
      o.signal,
      job.language,
    );
    await put(fileKey(job, 'report.pdf'), pdf, 'application/pdf');
    await put(fileKey(job, 'report.xlsx'), workbook(info, sheets, t('Тайлангийн тухай')), XLSX_TYPE);
    await Promise.all(puts);
    if (failed !== undefined) throw failed as Error;
    return result;
  } finally {
    // Дуудагч keys-ийг устгахаас өмнө явж буй бичилт дуусна.
    await Promise.all(puts);
  }
}

/** Цаасан дээр хаягтай бол координатын, хаяггүй бол «Газар» багана илүүц. Ганц нэг мөр нь хаяггүй бол тэр нүдэнд координат. */
export function forPrint(t: PdfTable): PdfTable {
  const keep = t.columns.map((c, i) => {
    const place = c.type === 'point' ? i - 1 : t.columns[i + 1]?.type === 'point' ? i : null;
    if (place === null) return true;
    const named = t.rows.some((r) => r[place] !== null);
    return c.type === 'point' ? !named : named;
  });
  const cut = <T>(list: readonly T[]): T[] => list.filter((_, i) => keep[i]);
  return {
    ...t,
    columns: cut(t.columns),
    rows: t.rows.map((r) => cut(r.map((v, i) => (v === null && t.columns[i + 1]?.type === 'point' ? (r[i + 1] ?? null) : v)))),
    total: t.total && cut(t.total),
  };
}

/** API захиалгад монголоор хадгалдаг ганц тогтмол нэр; бусад нь машин, бүлгийн нэр. */
const scopeText = (label: string, t: T): string => (label === 'Бүх машин' ? t('Бүх машин') : label);

const compareText = (p: Period, unfinished: boolean, t: T): string =>
  `${t('Өмнөх үе: {0} – {1}.', p.from, p.to)}${unfinished ? ` ${t('Тайлангийн хугацаа дуусаагүй тул өмнөх үеийн ижил мөч хүртэлхтэй харьцуулсан.')}` : ''}`;
const ABOUT: [TableKey, (job: ReportJob, t: T) => string][] = [
  ['compare', (j, t) => compareText(previousPeriod(j.from_date, j.to_date), new Zone(j.timezone).startOf(addDays(j.to_date, 1)) > Date.now(), t)],
  ['speeding', (j, t) => t('{0}-ээс дээш, дор хаяж 2 дараалсан цэг.', speedText(j.options.speed_limit_kmh, j.measures, t))],
  ['geofence_visits', (j, t) =>
      `${j.options.geofence_ids.length > 0 ? t('Сонгосон {0} геозон.', j.options.geofence_ids.length) : t('Бүх геозон.')} ${t('Геозоны хилээс 50 метрээс цааш гарсан үед «гарсан» гэж үзнэ. Хоёр цэгийн хооронд дайраад өнгөрснийг илрүүлэхгүй.')}`],
  ['engine_hours', (j, t) => {
    const fuel = idleFuel(j.options);
    const base = t('Асаалтын мэдрэгчээр. Мэдээлэл 5 минутаас удаан тасарсан үеийг оруулаагүй. Сул зогсолт: асаалттай мөртлөө 30 секундээс удаан зогссон.');
    return fuel ? `${base} ${idleCostText(fuel, t)}` : base;
  }],
  ['connection', (_, t) => t('Явж байхад 5 минут, зогсож байхад 2 цаг ба түүнээс удаан байршил ирээгүй үе.')],
  ['events', (_, t) => t('Анхааруулгын дүрмээр бүртгэгдсэн үйл явдал.')],
  ['last_data', (_, t) => t('Тайлангийн хугацааны доторх сүүлийн байршил.')],
  ['routes', (_, t) =>
      t('Эхлэх өдөр нь тайлангийн хугацаанд орсон маршрут. Зөрүү: сүүлийн цэгт төлөвлөснөөс хэдэн минут хожуу (хасах бол эрт) ирсэн. Хоцорсон: захиалгын амласан цагаас хойш ирсэн. Зайг бүх цэгтээ очсон маршрутад, буцах замгүйгээр харьцуулна; гарсан нь бүртгэгдээгүй бол эхний цэгээс.')],
  ['sensors', (_, t) =>
      t('Өдөр бүрээр, машинд тохируулсан мэдрэгчээр. Дундаж: бичлэгүүдийн дундаж, хугацаагаар жигнээгүй. Өөрчлөлт: өдрийн эхний ба сүүлийн бичлэгийн зөрүү; түлшинд зарцуулалт биш, цэнэглэлт орсон байж болно. Хасагдсан: зөв хүрээнээс гадуур эсвэл унтраалттай үеийн утга. Тохируулга нь тайлан гаргах үеийнх.')],
  ['driver_score', (j, t) => scoreText(j.options.speed_limit_kmh, j.measures, t)],
  ['driver_assignments', (_, t) =>
      t('Гүйлт, хурд нь тухайн жолоочийн хариуцсан хугацаанд, тайлангийн хугацааны дотор. Жолоочгүй явсныг тусдаа мөрөөр харуулна. Устгасан жолоочийн түүх орохгүй.')],
  ['chat', (_, t) =>
      t('Тухайн мөчид энэ машинд оноогдсон жолоочтой бичилцсэн мессеж. Машингүй байх үеийн мессеж орохгүй. Одоо танд харагдахгүй жолоочийн чат орохгүй.')],
  ['route_stops', (_, t) => t('Ирсэн, явсан цагийг GPS-ээр эсвэл гараар бүртгэсэн. Цуцалсан захиалгыг оруулаагүй.')],
];

const LISTED = 10;
/** Машинууд өөр өөр босготой бол нийтлэг нь эхэнд, бусдыг нэрээр: тоо яагаад өөр байгааг тайлангаас нь ойлгоно. */
export function stopText(units: readonly ReportUnit[], t: T = MN, m: Measures = METRIC): string {
  const groups = new Map<string, ReportUnit[]>();
  for (const u of units) {
    const key = t('Хурд {0}-ээс бага, {1} минут ба түүнээс удаан', speedText(u.stop_speed, m, t, 1), u.stop_min);
    groups.set(key, [...(groups.get(key) ?? []), u]);
  }
  const names = (list: readonly ReportUnit[]): string => {
    const first = list.slice(0, LISTED).map((u) => u.name).join(', ');
    return list.length > LISTED ? t('{0} болон өөр {1}', first, list.length - LISTED) : first;
  };
  const [main, ...rest] = [...groups].sort((a, b) => b[1].length - a[1].length);
  return [
    `${main?.[0] ?? ''}.`,
    ...rest.map(([rule, list]) => `${names(list)}: ${rule.toLowerCase()}.`),
    t('Түр зогсолт: 30 секундээс удаан ч энэ хугацаанд хүрээгүй.'),
  ].join(' ');
}

function about(job: ReportJob, r: ReportResult, zone: Zone, scope: string, t: T): [string, string][] {
  return [
    [t('Байгууллага'), job.tenant_name],
    [t('Хугацаа#тайлан'), `${job.from_date} – ${job.to_date}`],
    [t('Цагийн бүс'), job.timezone],
    [t('Хамрах хүрээ'), `${scope} (${t('{0} машин', r.units)})`],
    ...(r.units_hidden > 0
      ? ([[t('Орхигдсон'), t('{0} машиныг харах эрх хасагдсан эсвэл устгасан', r.units_hidden)]] as [string, string][])
      : []),
    [t('Мэдээлэлгүй машин'), String(r.units_without_data)],
    [t('Үүсгэсэн#огноо'), zone.text(Date.now())],
    [t('Зогсолт'), stopText(job.units, t, job.measures)],
    [
      t('Холбоогүй гүйлт'),
      t('Мэдээлэл 5 минутаас удаан тасарсан үед туулсан шулуун зай. Гүйлтэд орсон, дундаж хурдад ороогүй. Бодит зам үүнээс урт байж болно.'),
    ],
    [t('Дээд хурд'), t('{0}-ээс их хурдыг GPS-ийн алдаа гэж үзэж оруулаагүй.', speedText(200, job.measures, t))],
    ...(r.tables.some((x) => x.columns.some((c) => c.type === 'point'))
      ? ([[t('Газар'), t('Засаг захиргааны хил ба 60 метрийн доторх нэртэй гудамж, замаар. Эх сурвалж: ГЗБГЗЗГ, © OpenStreetMap contributors.')]] as [string, string][])
      : []),
    ...ABOUT.filter(([key]) => job.tables.includes(key)).map(([key, text]): [string, string] => [r.tables.find((x) => x.key === key)?.title ?? '', text(job, t)]),
  ];
}
