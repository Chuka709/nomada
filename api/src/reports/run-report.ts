import type { ReportJob } from '../db/reports-db';
import { csvHead, csvRow, Sheet, workbook } from './files';
import { Addresses } from './addresses';
import { Charts } from './charts';
import { mapUnit, type MapUnit } from './map-data';
import { PDF_TABLE_ROWS, type PdfTable, renderPdf } from './pdf';
import { fileKey, PAGE_ROWS, pageKey, type ReportResult } from './result';
import { type Bucket, type ReportSensor, SensorCharts, type SensorDays, sensorDays } from './sensor-table';
import { ReportRejected } from './rejected';
import type { RouteRow } from './route-tables';
import type { Points } from './segments';
import type { AssignmentRow, ChatRow } from './driver-tables';
import { type ReportZone, visitFinder } from './signals';
import { type AlertRow, DEFS, type ReportUnit, type Row, type TableKey, Totals, unitRows } from './tables';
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

  constructor(
    readonly key: TableKey,
    index: number,
    private readonly zone: Zone,
    private readonly putPage: (table: string, page: number, body: Buffer) => Promise<void>,
  ) {
    this.totals = new Totals(DEFS[key]);
    this.sheet = new Sheet(DEFS[key].title, index, DEFS[key].columns, zone);
    this.#csv = [Buffer.from(csvHead(DEFS[key].columns), 'utf8')];
  }

  async add(rows: readonly Row[]): Promise<void> {
    if (rows.length === 0) return;
    this.rows += rows.length;
    this.sheet.write(rows);
    this.#csv.push(Buffer.from(rows.map((r) => csvRow(r, DEFS[this.key].columns, this.zone)).join(''), 'utf8'));
    for (const r of rows) {
      this.totals.add(r);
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
      new TableWriter(key, i + 2, zone, (table, page, body) => put(pageKey(job, table, page), body, JSON_TYPE)),
  );
  const wanted = new Set(job.tables);
  // Зөвхөн сонгосон хүснэгтэд хэрэгтэйг уншина.
  const needBad = wanted.has('connection') || wanted.has('last_data');
  const needRoutes = wanted.has('routes') || wanted.has('route_stops');
  const until = Math.min(to, Date.now());
  const ahead: Promise<[Points, Float64Array, AlertRow[], RouteRow[], SensorDays[], AssignmentRow[], ChatRow[]]>[] = [];
  const dates = days.slice(1).map((_, i) => addDays(job.from_date, i));
  const charts = new Charts(wanted, dates);
  const sensorCharts = new SensorCharts(dates);
  const readSensors = async (u: ReportUnit): Promise<SensorDays[]> => {
    const sensors = await io.sensors(job, u.id);
    if (sensors.length === 0) return [];
    return sensorDays(sensors, await io.sensorBuckets(job.tenant_id, u.id, sensors, u.ignition, days, o.signal));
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
          wanted.has('driver_assignments') ? io.assignments(job, u.id, from, to) : [],
          wanted.has('chat') ? io.chat(job, u.id, from, to, MAX_ROWS + 1) : [],
        ]);
        // Энэ амлалтыг хараахан хүлээж аваагүй байхад өөр машины алдаанаас болж зогсож болно.
        read.catch(() => undefined);
        ahead.push(read);
      }
      const data = await ahead.shift();
      const unit = job.units[i];
      if (!data || !unit) break;
      const [points, bad, alerts, plans, sensors, assignments, chat] = data;
      o.signal.throwIfAborted();
      if (points.length === 0) empty += 1;
      const rows = unitRows(unit, points, zone, days, wanted, { speedLimit: job.options.speed_limit_kmh, visits, bad, alerts, routes: plans, sensors, assignments, chat, until });
      total += Object.values(rows).reduce((n, list) => n + list.length, 0);
      if (total > MAX_ROWS) throw new ReportRejected('too_many_rows');
      await addresses.fill(rows);
      for (const w of writers) {
        const list = rows[w.key] ?? [];
        await w.add(list);
        charts.add(w.key, unit.id, list);
      }
      sensorCharts.add(unit.name, sensors);
      const route = mapUnit(unit, points, job.units.length);
      if (route) routes.push(route);
      o.onProgress(i + 1);
      // Тооцоо event loop-ийг түгжихгүй: түрээс сунгах, /healthz хариулна.
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    const sheets = [];
    const tables: ReportResult['tables'] = [];
    const printed: PdfTable[] = [];
    for (const w of writers) {
      const csv = await w.end();
      await put(fileKey(job, `${w.key}.csv`), csv, 'text/csv; charset=utf-8');
      const totalRow = w.totals.row();
      sheets.push({ name: DEFS[w.key].title, entry: w.sheet.end(totalRow) });
      tables.push({ key: w.key, title: DEFS[w.key].title, columns: DEFS[w.key].columns, rows: w.rows, total: totalRow });
      printed.push(forPrint({ title: DEFS[w.key].title, columns: DEFS[w.key].columns, rows: w.head, total: totalRow, count: w.rows }));
    }
    const result: ReportResult = {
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
    const info = about(job, result, zone);
    if (routes.length > 0) await put(fileKey(job, 'map.json'), Buffer.from(JSON.stringify({ units: routes }), 'utf8'), JSON_TYPE);
    const pdf = await renderPdf(
      { title: 'Тайлан', subtitle: `${job.scope_label} · ${job.from_date} – ${job.to_date} · ${job.tenant_name}`, about: info, charts: result.charts, sensorCharts: result.sensor_charts, tables: printed },
      zone,
      o.signal,
    );
    await put(fileKey(job, 'report.pdf'), pdf, 'application/pdf');
    await put(fileKey(job, 'report.xlsx'), workbook(info, sheets), XLSX_TYPE);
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

const ABOUT: [TableKey, (job: ReportJob) => string][] = [
  ['speeding', (j) => `${String(j.options.speed_limit_kmh)} км/ц-ээс дээш, дор хаяж 2 дараалсан цэг.`],
  ['geofence_visits', (j) =>
      `${j.options.geofence_ids.length > 0 ? `Сонгосон ${String(j.options.geofence_ids.length)} геозон. ` : 'Бүх геозон. '}Геозоны хилээс 50 метрээс цааш гарсан үед «гарсан» гэж үзнэ. Хоёр цэгийн хооронд дайраад өнгөрснийг илрүүлэхгүй.`],
  ['engine_hours', () => 'Асаалтын мэдрэгчээр. Мэдээлэл 5 минутаас удаан тасарсан үеийг оруулаагүй. Сул зогсолт: асаалттай мөртлөө 30 секундээс удаан зогссон.'],
  ['connection', () => 'Явж байхад 5 минут, зогсож байхад 2 цаг ба түүнээс удаан байршил ирээгүй үе.'],
  ['events', () => 'Анхааруулгын дүрмээр бүртгэгдсэн үйл явдал.'],
  ['last_data', () => 'Тайлангийн хугацааны доторх сүүлийн байршил.'],
  ['routes', () =>
      'Эхлэх өдөр нь тайлангийн хугацаанд орсон маршрут. Зөрүү: сүүлийн цэгт төлөвлөснөөс хэдэн минут хожуу (хасах бол эрт) ирсэн. Хоцорсон: захиалгын амласан цагаас хойш ирсэн. Зайг бүх цэгтээ очсон маршрутад, буцах замгүйгээр харьцуулна; гарсан нь бүртгэгдээгүй бол эхний цэгээс.'],
  ['sensors', () =>
      'Өдөр бүрээр, машинд тохируулсан мэдрэгчээр. Дундаж: бичлэгүүдийн дундаж, хугацаагаар жигнээгүй. Өөрчлөлт: өдрийн эхний ба сүүлийн бичлэгийн зөрүү; түлшинд зарцуулалт биш, цэнэглэлт орсон байж болно. Хасагдсан: зөв хүрээнээс гадуур эсвэл унтраалттай үеийн утга. Тохируулга нь тайлан гаргах үеийнх.'],
  ['driver_assignments', () =>
      'Гүйлт, хурд нь тухайн жолоочийн хариуцсан хугацаанд, тайлангийн хугацааны дотор. Жолоочгүй явсныг тусдаа мөрөөр харуулна. Устгасан жолоочийн түүх орохгүй.'],
  ['chat', () =>
      'Тухайн мөчид энэ машинд оноогдсон жолоочтой бичилцсэн мессеж. Машингүй байх үеийн мессеж орохгүй. Одоо танд харагдахгүй жолоочийн чат орохгүй.'],
  ['route_stops', () => 'Ирсэн, явсан цагийг GPS-ээр эсвэл гараар бүртгэсэн. Цуцалсан захиалгыг оруулаагүй.'],
];

const LISTED = 10;
/** Машинууд өөр өөр босготой бол нийтлэг нь эхэнд, бусдыг нэрээр: тоо яагаад өөр байгааг тайлангаас нь ойлгоно. */
export function stopText(units: readonly ReportUnit[]): string {
  const groups = new Map<string, ReportUnit[]>();
  for (const u of units) {
    const key = `Хурд ${String(u.stop_speed)} км/ц-ээс бага, ${String(u.stop_min)} минут ба түүнээс удаан`;
    groups.set(key, [...(groups.get(key) ?? []), u]);
  }
  const names = (list: readonly ReportUnit[]): string =>
    list.slice(0, LISTED).map((u) => u.name).join(', ') + (list.length > LISTED ? ` болон өөр ${String(list.length - LISTED)}` : '');
  const [main, ...rest] = [...groups].sort((a, b) => b[1].length - a[1].length);
  return [
    `${main?.[0] ?? ''}.`,
    ...rest.map(([rule, list]) => `${names(list)}: ${rule.toLowerCase()}.`),
    'Түр зогсолт: 30 секундээс удаан ч энэ хугацаанд хүрээгүй.',
  ].join(' ');
}

function about(job: ReportJob, r: ReportResult, zone: Zone): [string, string][] {
  return [
    ['Байгууллага', job.tenant_name],
    ['Хугацаа', `${job.from_date} – ${job.to_date}`],
    ['Цагийн бүс', job.timezone],
    ['Хамрах хүрээ', `${job.scope_label} (${String(r.units)} машин)`],
    ...(r.units_hidden > 0
      ? ([['Орхигдсон', `${String(r.units_hidden)} машиныг харах эрх хасагдсан эсвэл устгасан`]] as [string, string][])
      : []),
    ['Мэдээлэлгүй машин', String(r.units_without_data)],
    ['Үүсгэсэн', zone.text(Date.now())],
    ['Зогсолт', stopText(job.units)],
    [
      'Холбоогүй гүйлт',
      'Мэдээлэл 5 минутаас удаан тасарсан үед туулсан шулуун зай. Гүйлтэд орсон, дундаж хурдад ороогүй. Бодит зам үүнээс урт байж болно.',
    ],
    ['Дээд хурд', '200 км/ц-ээс их хурдыг GPS-ийн алдаа гэж үзэж оруулаагүй.'],
    ...(job.tables.some((k) => DEFS[k].columns.some((c) => c.type === 'point'))
      ? ([['Газар', 'Засаг захиргааны хил ба 60 метрийн доторх нэртэй гудамж, замаар. Эх сурвалж: ГЗБГЗЗГ, © OpenStreetMap contributors.']] as [string, string][])
      : []),
    ...ABOUT.filter(([key]) => job.tables.includes(key)).map(([key, text]): [string, string] => [DEFS[key].title, text(job)]),
  ];
}
