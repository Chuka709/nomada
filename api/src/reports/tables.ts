// Тайлангийн хүснэгтүүд: багана нэг удаа тодорхойлогдож, вэб, XLSX, CSV бүгд үүнээс зурна.
import type { Module } from '../access/modules';
import { localUnit, type Measures, METRIC } from '../common/measures';
import { MN, type T } from '../i18n/t';
import { type Cut, daily, distanceM, type Points, segment, type Segments, spanMs, type StopRule, type Trip } from './segments';
import { cumulativeKm, engineSpans, type Gap, gaps, ignitionFault, type IgnitionFault, speeding, type Visit } from './signals';
import { compareRow, percent } from './compare';
import { type AssignmentRow, assignmentRows, type ChatRow, chatRows } from './driver-tables';
import { type RouteRow, routeRows, routeStopRows } from './route-tables';
import { type SensorDays, sensorRows } from './sensor-table';
import type { Zone } from './zone';

export const TABLES = [
  'summary', 'compare', 'daily', 'trips', 'stops', 'short_stops', 'unfinished_trips',
  'speeding', 'geofence_visits', 'engine_hours', 'connection', 'events', 'last_data', 'routes', 'route_stops', 'sensors',
  'driver_score', 'driver_assignments', 'chat',
] as const;
/** Тусдаа API нь эдгээр эрхийг шаарддаг тул тайлангаар ч мөн адил. Хуваарьт: `app.enqueue_scheduled_report`. */
export const TABLE_PERMISSION: Readonly<Partial<Record<string, 'positions.view' | 'orders.manage' | 'drivers.view' | 'chat.use'>>> = {
  geofence_visits: 'positions.view',
  events: 'positions.view',
  last_data: 'positions.view',
  sensors: 'positions.view',
  routes: 'orders.manage',
  route_stops: 'orders.manage',
  driver_score: 'drivers.view',
  driver_assignments: 'drivers.view',
  chat: 'chat.use',
};
/** Өөр модулийн өгөгдөл. */
export const TABLE_MODULE: Readonly<Partial<Record<string, Module>>> = {
  geofence_visits: 'alerts',
  events: 'alerts',
  routes: 'delivery',
  route_stops: 'delivery',
  chat: 'delivery',
};
export type TableKey = (typeof TABLES)[number];

/** `value` — мэдрэгчийн тоо (нэгж нь тусдаа баганад) эсвэл «Тийм», «Үгүй»; `time` — Unix мс, `duration` — мс, `point` — `lat, lon` текст, `date` — `YYYY-MM-DD`. */
export type ColumnType = 'text' | 'time' | 'date' | 'duration' | 'km' | 'speed' | 'int' | 'value' | 'point';
export interface Column {
  key: string;
  label: string;
  type: ColumnType;
}
export type Cell = string | number | null;
export type Row = Cell[];
export interface TableDef {
  title: string;
  columns: Column[];
  /** Нийт дүнд нэмэгдэх багана. Дээд хурдад нэмэх биш, хамгийн их нь. */
  sum: string[];
}

const c = (key: string, label: string, type: ColumnType): Column => ({ key, label, type });
/** Газар ба координат: газрыг `Addresses` бөглөнө, `point` баганын яг өмнө байна. */
const spot = (key: string, place: string, point: string): Column[] => [c(`${key}_place`, place, 'text'), c(key, point, 'point')];
const UNIT = [c('unit', 'Машин', 'text'), c('plate', 'Улсын дугаар', 'text')];
const DISTANCE = [c('km', 'Гүйлт, км', 'km'), c('silent_km', 'Үүнээс холбоогүй, км', 'km')];
const SILENT = c('silent', 'Холбоогүй явсан хугацаа', 'duration');
const DRIVE = [
  c('drive', 'Явсан хугацаа', 'duration'),
  SILENT,
  c('stop', 'Зогссон хугацаа', 'duration'),
  c('avg', 'Дундаж хурд, км/ц', 'speed'),
  c('max', 'Дээд хурд, км/ц', 'speed'),
];
const TRIP = [
  ...UNIT,
  c('start', 'Эхэлсэн', 'time'),
  c('end', 'Дууссан', 'time'),
  c('duration', 'Хугацаа', 'duration'),
  SILENT,
  ...DISTANCE,
  c('avg', 'Дундаж хурд, км/ц', 'speed'),
  c('max', 'Дээд хурд, км/ц', 'speed'),
  c('short_stops', 'Түр зогсолт', 'int'),
  ...spot('start_point', 'Эхэлсэн газар', 'Эхэлсэн цэг'),
  ...spot('end_point', 'Дууссан газар', 'Дууссан цэг'),
];
const STOP = [
  ...UNIT,
  c('start', 'Эхэлсэн', 'time'),
  c('end', 'Дууссан', 'time'),
  c('duration', 'Хугацаа', 'duration'),
  ...spot('point', 'Газар', 'Координат'),
];

/** Нэр нь монгол, `#` тэмдэглэгээтэй байж болно: харуулахад `tableDefs`. */
export const DEFS: Record<TableKey, TableDef> = {
  summary: {
    title: 'Хураангуй',
    columns: [
      ...UNIT,
      ...DISTANCE,
      ...DRIVE,
      c('trips', 'Аялал', 'int'),
      c('stops', 'Зогсолт', 'int'),
      c('days', 'Мэдээлэлтэй өдөр', 'int'),
      c('last', 'Сүүлийн мэдээлэл', 'time'),
    ],
    sum: ['km', 'silent_km', 'drive', 'silent', 'stop', 'trips', 'stops'],
  },
  compare: {
    title: 'Өмнөх үетэй харьцуулалт',
    columns: [
      ...UNIT,
      c('km', 'Гүйлт, км', 'km'),
      c('prev_km', 'Өмнөх гүйлт, км', 'km'),
      c('diff_km', 'Зөрүү, км', 'km'),
      c('pct', 'Зөрүү, %', 'int'),
      c('drive', 'Явсан хугацаа', 'duration'),
      c('prev_drive', 'Өмнөх явсан хугацаа', 'duration'),
      c('trips', 'Аялал', 'int'),
      c('prev_trips', 'Өмнөх аялал', 'int'),
      // Өмнөх үед хагас мэдээлэлтэй машины их хувь нь өсөлт биш: үүнээс харагдана.
      c('days', 'Мэдээлэлтэй өдөр', 'int'),
      c('prev_days', 'Өмнөх мэдээлэлтэй өдөр', 'int'),
      c('note', 'Тайлбар', 'text'),
    ],
    sum: ['km', 'prev_km', 'drive', 'prev_drive', 'trips', 'prev_trips'],
  },
  daily: {
    title: 'Өдрөөр',
    columns: [...UNIT, c('date', 'Өдөр', 'date'), ...DISTANCE, ...DRIVE, c('trips', 'Аялал', 'int'), c('stops', 'Зогсолт', 'int')],
    sum: ['km', 'silent_km', 'drive', 'silent', 'stop', 'trips', 'stops'],
  },
  trips: { title: 'Аялал', columns: TRIP, sum: ['duration', 'silent', 'km', 'silent_km', 'short_stops'] },
  stops: {
    title: 'Зогсолт',
    columns: [...STOP, c('moved_km', 'Холбоогүй шилжсэн, км', 'km')],
    sum: ['duration'],
  },
  short_stops: { title: 'Түр зогсолт', columns: STOP, sum: ['duration'] },
  unfinished_trips: {
    title: 'Дуусаагүй аялал',
    columns: [...TRIP, c('cut', 'Тасарсан тал', 'text')],
    sum: ['duration', 'silent', 'km', 'silent_km', 'short_stops'],
  },
  speeding: {
    title: 'Хурд хэтрэлт',
    columns: [
      ...UNIT,
      c('start', 'Эхэлсэн', 'time'),
      c('end', 'Дууссан', 'time'),
      c('duration', 'Хугацаа', 'duration'),
      c('limit', 'Хязгаар, км/ц', 'speed'),
      c('max', 'Дээд хурд, км/ц', 'speed'),
      c('avg', 'Дундаж хурд, км/ц', 'speed'),
      c('km', 'Туулсан, км', 'km'),
      ...spot('point', 'Газар', 'Координат'),
    ],
    sum: ['duration', 'km'],
  },
  geofence_visits: {
    title: 'Геозонд очсон',
    columns: [
      ...UNIT,
      c('zone', 'Геозон', 'text'),
      c('start', 'Орсон', 'time'),
      c('end', 'Гарсан#геозон', 'time'),
      c('duration', 'Дотор байсан', 'duration'),
      c('km', 'Дотор туулсан, км', 'km'),
      c('note', 'Тайлбар', 'text'),
    ],
    sum: ['duration', 'km'],
  },
  engine_hours: {
    title: 'Мото цаг',
    columns: [
      ...UNIT,
      c('date', 'Өдөр', 'date'),
      c('first', 'Эхэлж асаасан', 'time'),
      c('last', 'Сүүлд унтраасан', 'time'),
      c('engine', 'Мото цаг', 'duration'),
      c('moving', 'Хөдөлгөөнтэй', 'duration'),
      c('idle', 'Сул зогсолт', 'duration'),
      c('starts', 'Асаалт', 'int'),
      c('note', 'Тайлбар', 'text'),
    ],
    sum: ['engine', 'moving', 'idle', 'starts'],
  },
  connection: {
    title: 'Холболтын асуудал',
    columns: [
      ...UNIT,
      c('start', 'Тасарсан', 'time'),
      c('end', 'Сэргэсэн', 'time'),
      c('duration', 'Хугацаа', 'duration'),
      c('state', 'Энэ үед', 'text'),
      c('note', 'Тайлбар', 'text'),
      c('moved_km', 'Шилжсэн, км', 'km'),
      ...spot('start_point', 'Тасарсан газар', 'Тасарсан цэг'),
      ...spot('end_point', 'Сэргэсэн газар', 'Сэргэсэн цэг'),
    ],
    sum: ['duration', 'moved_km'],
  },
  events: {
    title: 'Үйл явдал',
    columns: [
      ...UNIT,
      c('rule', 'Дүрэм', 'text'),
      c('severity', 'Түвшин', 'text'),
      c('start', 'Эхэлсэн', 'time'),
      c('end', 'Дууссан', 'time'),
      c('duration', 'Хугацаа', 'duration'),
      c('max', 'Дээд хурд, км/ц', 'speed'),
      ...spot('point', 'Газар', 'Координат'),
      c('acknowledged', 'Хүлээн авсан', 'time'),
      c('acknowledged_by', 'Хэн', 'text'),
    ],
    sum: [],
  },
  last_data: {
    title: 'Сүүлийн мэдээлэл',
    columns: [
      ...UNIT,
      c('last', 'Сүүлийн байршил', 'time'),
      c('age', 'Өнгөрсөн хугацаа', 'duration'),
      c('state', 'Төлөв', 'text'),
      c('since', 'Зогссон цаг', 'time'),
      c('speed', 'Хурд, км/ц', 'speed'),
      c('ignition', 'Асаалт#мэдрэгч', 'text'),
      ...spot('point', 'Газар', 'Координат'),
      c('note', 'Тайлбар', 'text'),
    ],
    sum: [],
  },
  routes: {
    title: 'Маршрутын биелэлт',
    columns: [
      ...UNIT,
      c('date', 'Өдөр', 'date'),
      c('plan_start', 'Гарах цаг', 'time'),
      c('start', 'Гарсан#маршрут', 'time'),
      c('plan_end', 'Дуусах цаг', 'time'),
      c('end', 'Дууссан', 'time'),
      c('diff', 'Зөрүү, мин', 'int'),
      c('plan_km', 'Төлөвлөсөн, км', 'km'),
      c('km', 'Явсан, км', 'km'),
      c('stops', 'Цэг#тоо', 'int'),
      c('visited', 'Очсон', 'int'),
      c('on_time', 'Цагтаа', 'int'),
      c('late', 'Хоцорсон', 'int'),
      c('delivered', 'Хүргэсэн', 'int'),
      c('failed', 'Амжилтгүй', 'int'),
      c('proofs', 'Баталгаатай', 'int'),
      c('note', 'Тайлбар', 'text'),
    ],
    // Зай зөвхөн дууссан маршрутад гардаг тул нийт дүн нь төөрөгдүүлнэ.
    sum: ['stops', 'visited', 'on_time', 'late', 'delivered', 'failed', 'proofs'],
  },
  route_stops: {
    title: 'Маршрутын цэг',
    columns: [
      ...UNIT,
      c('date', 'Өдөр', 'date'),
      c('n', '№', 'int'),
      c('stop', 'Цэг', 'text'),
      c('orders', 'Захиалга', 'int'),
      c('plan', 'Ирэх цаг', 'time'),
      c('arrived', 'Ирсэн', 'time'),
      c('diff', 'Зөрүү, мин', 'int'),
      c('to', 'Амласан цаг', 'time'),
      c('late', 'Хоцорсон, мин', 'int'),
      c('departed', 'Явсан', 'time'),
      c('plan_service', 'Төлөвлөсөн зогсолт', 'duration'),
      c('service', 'Бодит зогсолт', 'duration'),
      c('source', 'Бүртгэсэн', 'text'),
      c('result', 'Үр дүн', 'text'),
      c('note', 'Тайлбар', 'text'),
    ],
    sum: [],
  },
  driver_score: {
    title: 'Жолоодлогын үнэлгээ',
    columns: [
      c('driver', 'Жолооч', 'text'),
      c('units', 'Машин', 'text'),
      c('score', 'Оноо', 'int'),
      c('km', 'Гүйлт, км', 'km'),
      c('drive', 'Явсан хугацаа', 'duration'),
      c('over', 'Хурд хэтрүүлсэн хугацаа', 'duration'),
      c('max', 'Дээд хурд, км/ц', 'speed'),
      c('speed_loss', 'Хурдаар хассан оноо', 'int'),
      c('accel', 'Огцом хурдалсан', 'int'),
      c('brake', 'Огцом тоормосолсон', 'int'),
      c('corner', 'Огцом эргэсэн', 'int'),
      c('harsh_loss', 'Огцом үйлдлээр хассан оноо', 'int'),
      c('note', 'Тайлбар', 'text'),
    ],
    sum: ['km', 'drive', 'over', 'max'],
  },
  driver_assignments: {
    title: 'Жолоочийн оноолт',
    columns: [
      ...UNIT,
      c('driver', 'Жолооч', 'text'),
      c('start', 'Суусан', 'time'),
      c('end', 'Буусан', 'time'),
      c('duration', 'Хариуцсан хугацаа', 'duration'),
      c('km', 'Гүйлт, км', 'km'),
      c('drive', 'Явсан хугацаа', 'duration'),
      SILENT,
      c('max', 'Дээд хурд, км/ц', 'speed'),
      c('source', 'Оноосон', 'text'),
      c('note', 'Тайлбар', 'text'),
    ],
    sum: ['km', 'drive', 'silent', 'max'],
  },
  chat: {
    title: 'Чат',
    columns: [
      ...UNIT,
      c('driver', 'Жолооч', 'text'),
      c('time', 'Бичсэн цаг', 'time'),
      c('author', 'Хэн', 'text'),
      c('body', 'Мессеж', 'text'),
      c('order', 'Захиалга №', 'int'),
      c('seen', 'Уншсан', 'text'),
      c('late', 'Хожуу ирсэн', 'time'),
    ],
    sum: [],
  },
  sensors: {
    title: 'Мэдрэгч#хүснэгт',
    columns: [
      ...UNIT,
      c('sensor', 'Мэдрэгч', 'text'),
      c('measure', 'Нэгж', 'text'),
      c('date', 'Өдөр', 'date'),
      c('first', 'Эхний', 'value'),
      c('last', 'Сүүлийн', 'value'),
      c('change', 'Өөрчлөлт', 'value'),
      c('min', 'Бага', 'value'),
      c('avg', 'Дундаж', 'value'),
      c('max', 'Их', 'value'),
      c('records', 'Бичлэг', 'int'),
      c('excluded', 'Хасагдсан', 'int'),
      c('note', 'Тайлбар', 'text'),
    ],
    // Өөр мэдрэгчийн утга нэмэгдэхгүй.
    sum: [],
  },
};

/** Баганын утгыг хүний нэгж рүү (ADR-0035). Хурдны хязгаар нь бүхлээр: миль/ц-аар бичсэн 50 нь 49.7 болж харагдахгүй. */
const COLUMN_UNIT: Partial<Record<ColumnType, string>> = { km: 'км', speed: 'км/ц' };
export function localRow(columns: readonly Column[], m: Measures): (row: Row) => Row {
  if (m.distance === 'km') return (row) => row;
  const { factor } = localUnit('км', m, MN);
  return (row) =>
    row.map((v, i) => {
      const col = columns[i];
      if (typeof v !== 'number' || !col || !COLUMN_UNIT[col.type]) return v;
      return round(v * factor, col.type === 'km' ? 2 : col.key === 'limit' ? 0 : 1);
    });
}
function localLabel(col: Column, m: Measures, t: T): string {
  const label = t(col.label);
  const own = COLUMN_UNIT[col.type];
  return own && m.distance === 'mi' ? label.replace(new RegExp(`${t(own)}$`), localUnit(own, m, t).unit) : label;
}

/** Хүснэгт, баганын нэр өгсөн хэл, нэгжээр. */
export const tableDefs = (t: T, m: Measures = METRIC): Record<TableKey, TableDef> =>
  Object.fromEntries(
    TABLES.map((k) => [k, { ...DEFS[k], title: t(DEFS[k].title), columns: DEFS[k].columns.map((x) => ({ ...x, label: localLabel(x, m, t) })) }]),
  ) as Record<TableKey, TableDef>;

export interface ReportUnit {
  id: string;
  name: string;
  plate: string | null;
  /** Асаалтын мэдрэгч найдвартай эсэх. */
  ignition: boolean;
  /** Аялал, зогсолтын босго: минут, км/ц. */
  stop_min: number;
  stop_speed: number;
}
export const stopRule = (u: ReportUnit): StopRule => ({ minMinutes: u.stop_min, speedKmh: u.stop_speed });

const CUT: Record<Exclude<Cut, null>, string> = {
  start: 'Эхлэл нь тайлангийн хугацаанаас өмнө',
  end: 'Төгсгөл нь хараахан ирээгүй',
  both: 'Эхлэл, төгсгөл хоёулаа хугацаанаас гадуур',
};
const HOUR = 3_600_000;
const round = (v: number, d: number): number => Math.round(v * 10 ** d) / 10 ** d;
export const km = (v: number): number => round(v, 2);
export const speed = (v: number | null): number | null => (v === null ? null : round(v, 1));
/** Дундаж хурд зөвхөн холбоотой хэсгээр. Богино аялалд GPS-ийн цагийн алдаанаас дундаж нь дээд хурдаас их гарч болно: дээд хурдаар хязгаарлана. */
export function average(kilometres: number, ms: number, max: number | null): number | null {
  if (ms <= 0) return null;
  const v = kilometres / (ms / HOUR);
  return round(max === null ? v : Math.min(v, max), 1);
}
/** `spot()`-ийн хоёр нүд: газар (хожим бөглөнө), координат. */
const spotAt = (lat: number, lon: number): Cell[] => [null, `${lat.toFixed(5)}, ${lon.toFixed(5)}`];
const point = (p: Points, i: number): Cell[] => spotAt(p.lat[i] ?? 0, p.lon[i] ?? 0);
/** Зогсолтын доторх GPS-ийн хэлбэлзэл биш, бодит шилжилт (ачуулсан, төхөөрөмж унтраалттай явсан). */
const MOVED_MIN_M = 500;

export interface AlertRow {
  rule: string;
  severity: string;
  start: number;
  end: number | null;
  maxSpeed: number | null;
  lat: number;
  lon: number;
  acknowledgedAt: number | null;
  acknowledgedBy: string | null;
}
/** Цэгээс гадуурх эх өгөгдөл, тохиргоо. Сонгоогүй хүснэгтийнх хоосон. */
export interface Extras {
  speedLimit: number;
  visits: (p: Points) => Visit[];
  /** Байршил нь хүчингүй бичлэгийн цаг, өсөхөөр. */
  bad: Float64Array;
  alerts: readonly AlertRow[];
  routes: readonly RouteRow[];
  sensors: readonly SensorDays[];
  assignments: readonly AssignmentRow[];
  chat: readonly ChatRow[];
  /** `compare`: өмнөх үеийн хураангуйн мөр. */
  before?: Row | undefined;
  /** Тайлангийн төгсгөл, гэхдээ одоогоос хойш биш: ирээгүй цагийг «тасарсан» гэж тооцохгүй. */
  until: number;
  /** Нүдний бичвэрийн хэл. */
  t: T;
}

const IGNITION_NOTE: Record<IgnitionFault, string> = {
  off: 'Асаалтын мэдрэгчгүй гэж тохируулсан',
  silent: 'Төхөөрөмж асаалтын мэдээлэл илгээгээгүй',
  unwired: 'Явж байхдаа ч унтраалттай гэж илгээсэн: асаалтын утас холбогдоогүй бололтой',
};
const SEVERITY: Record<string, string> = { info: 'Мэдээлэл', warning: 'Анхааруулга', critical: 'Ноцтой' };

/** Мэдрэгчгүй машины «унтраалттай» нь бодит биш: зогсолтод ч тооцохгүй. */
export const usable = (u: Pick<ReportUnit, 'ignition'>, raw: Points): Points =>
  u.ignition ? raw : { ...raw, ign: new Int8Array(raw.length).fill(-1) };

/** Нэг машины бүх хүснэгтийн мөр. */
export function unitRows(
  u: ReportUnit,
  raw: Points,
  zone: Zone,
  days: readonly number[],
  wanted: ReadonlySet<TableKey>,
  x: Extras,
): Partial<Record<TableKey, Row[]>> {
  const p = usable(u, raw);
  const s = segment(p, stopRule(u));
  const perDay = daily(p, s, days);
  const who: Row = [u.name, u.plate];
  const at = (i: number): number => p.t[i] ?? 0;
  const out: Partial<Record<TableKey, Row[]>> = {};
  const totals = (list: typeof perDay): { row: Row; any: boolean } => {
    let k = 0;
    let silent = 0;
    let drive = 0;
    let silentMs = 0;
    let stop = 0;
    let max: number | null = null;
    let trips = 0;
    let stops = 0;
    for (const d of list) {
      k += d.km;
      silent += d.silentKm;
      drive += d.driveMs;
      silentMs += d.silentMs;
      stop += d.stopMs;
      trips += d.trips;
      stops += d.stops;
      if (d.maxSpeed !== null && (max === null || d.maxSpeed > max)) max = d.maxSpeed;
    }
    return { row: [km(k), km(silent), drive, silentMs, stop, average(k - silent, drive, max), speed(max), trips, stops], any: list.some((d) => d.covered) };
  };

  if (wanted.has('summary') || wanted.has('compare')) {
    const t = totals(perDay);
    out.summary = [
      // Мэдээлэлгүй машиныг орхихгүй: 0 биш, хоосон утгатай мөр.
      t.any
        ? [...who, ...t.row, perDay.filter((d) => d.covered).length, at(p.length - 1)]
        : [...who, null, null, null, null, null, null, null, null, null, 0, null],
    ];
  }
  if (wanted.has('compare')) {
    const cell = (row: Row, k: string): Cell => row[DEFS.summary.columns.findIndex((col) => col.key === k)] ?? null;
    out.compare = [compareRow(who, out.summary?.[0], x.before, cell, x.t)];
  }
  if (wanted.has('daily')) {
    out.daily = perDay.flatMap((d, i) =>
      d.covered ? [[...who, zone.date(days[i] ?? 0), ...totals([d]).row]] : [],
    );
  }
  const tripRow = (t: Trip): Row => {
    const ms = spanMs(p, t);
    return [
      ...who, at(t.i0), at(t.i1), ms, t.silentMs, km(t.km), km(t.silentKm),
      average(t.km - t.silentKm, ms - t.silentMs, t.maxSpeed), speed(t.maxSpeed),
      t.shortStops, ...point(p, t.i0), ...point(p, t.i1),
    ];
  };
  if (wanted.has('trips')) out.trips = s.trips.map(tripRow);
  if (wanted.has('unfinished_trips')) {
    out.unfinished_trips = s.trips.flatMap((t) => (t.cut === null ? [] : [[...tripRow(t), x.t(CUT[t.cut])]]));
  }
  if (wanted.has('stops')) {
    out.stops = s.stops.map((r) => {
      const moved = distanceM(p, r.i0, r.i1);
      return [...who, at(r.i0), at(r.i1), spanMs(p, r), ...point(p, r.i0), moved >= MOVED_MIN_M ? km(moved / 1000) : null];
    });
  }
  if (wanted.has('short_stops')) {
    out.short_stops = s.shortStops.map((r) => [...who, at(r.i0), at(r.i1), spanMs(p, r), ...point(p, r.i0)]);
  }
  const needKm = wanted.has('speeding') || wanted.has('geofence_visits') || wanted.has('routes');
  const cum = needKm ? cumulativeKm(p, s) : new Float64Array();
  const kmOf = (r: { i0: number; i1: number }): number => (cum[r.i1] ?? 0) - (cum[r.i0] ?? 0);
  if (wanted.has('speeding')) {
    out.speeding = speeding(p, x.speedLimit).map((r) => {
      const ms = spanMs(p, r);
      return [...who, at(r.i0), at(r.i1), ms, x.speedLimit, r.max, average(kmOf(r), ms, r.max), km(kmOf(r)), ...point(p, r.i0)];
    });
  }
  if (wanted.has('geofence_visits')) {
    out.geofence_visits = x.visits(p).map((v) => [...who, v.zone, at(v.i0), at(v.i1), spanMs(p, v), km(kmOf(v)), visitNote(v, x.t)]);
  }
  if (wanted.has('engine_hours')) out.engine_hours = engineRows(u, p, s, zone, days, x.t);
  if (wanted.has('connection')) {
    out.connection = gaps(p, x.bad, days[0] ?? 0, x.until).map((g) => {
      const moved = g.i0 !== null && g.i1 !== null ? distanceM(p, g.i0, g.i1) : 0;
      return [
        ...who, g.i0 === null ? null : g.from, g.i1 === null ? null : g.to, g.to - g.from,
        g.moving ? x.t('Явж байсан') : g.i0 === null || g.i1 === null ? null : x.t('Зогсож байсан'),
        gapNote(g, x.t),
        moved >= MOVED_MIN_M ? km(moved / 1000) : null,
        ...(g.i0 === null ? [null, null] : point(p, g.i0)), ...(g.i1 === null ? [null, null] : point(p, g.i1)),
      ];
    });
  }
  if (wanted.has('events')) {
    out.events = x.alerts.map((a) => [
      ...who, a.rule, x.t(SEVERITY[a.severity] ?? a.severity), a.start, a.end, a.end === null ? null : a.end - a.start,
      speed(a.maxSpeed), ...spotAt(a.lat, a.lon), a.acknowledgedAt, a.acknowledgedBy,
    ]);
  }
  if (wanted.has('routes')) out.routes = routeRows(who, x.routes, p, cum, days[0] ?? 0, days.at(-1) ?? 0, x.t);
  if (wanted.has('route_stops')) out.route_stops = routeStopRows(who, x.routes, x.t);
  if (wanted.has('sensors')) out.sensors = sensorRows(who, x.sensors, (d) => zone.date(days[d] ?? 0), x.t);
  if (wanted.has('driver_assignments')) {
    out.driver_assignments = assignmentRows(who, x.assignments, p, s, days[0] ?? 0, days.at(-1) ?? 0, x.until, x.t);
  }
  if (wanted.has('chat')) out.chat = chatRows(who, x.chat, x.t);
  if (wanted.has('last_data')) out.last_data = [lastRow(u, p, s, x)];
  return out;
}

function visitNote(v: Visit, t: T): string | null {
  if (v.fromStart && v.toEnd) return t('Бүх хугацаанд дотор');
  if (v.fromStart) return t('Хугацааны эхэнд дотор байсан');
  return v.toEnd ? t('Дотор хэвээр') : null;
}
/** GPS-гүй бичлэг хааяа нэг ирсэн бол үндсэн шалтгаан нь холбоо тасарсан: дунджаар үүнээс ойр ирвэл л GPS-ийнх. */
const NO_FIX_EVERY_MS = 60 * 60_000;
function gapNote(g: Gap, t: T): string {
  const parts: string[] = [];
  if (g.i0 === null && g.i1 === null) parts.push(t('Энэ хугацаанд байршил ирээгүй'));
  else if (g.i0 === null) parts.push(t('Хугацааны эхнээс'));
  else if (g.i1 === null) parts.push(t('Хараахан сэргээгүй'));
  if (g.noFix === 0) parts.push(t('Мэдээлэл ирээгүй'));
  else if (g.noFix * NO_FIX_EVERY_MS >= g.to - g.from) parts.push(t('GPS байршил тогтоогоогүй ({0} бичлэг)', g.noFix));
  else parts.push(t('Мэдээлэл бараг ирээгүй (GPS-гүй {0} бичлэг)', g.noFix));
  return parts.join('. ');
}

/** Өдөр бүрээр: шөнө дамнасан үеийг хоёр өдөрт хуваана. Мэдрэгч нь ашиглагдахгүй бол шалтгаантай ганц мөр. */
function engineRows(u: ReportUnit, p: Points, s: Segments, zone: Zone, days: readonly number[], t: T): Row[] {
  if (p.length === 0) return [];
  const fault = ignitionFault(p, u.ignition);
  if (fault) return [[u.name, u.plate, null, null, null, null, null, null, null, t(IGNITION_NOTE[fault])]];
  const list: { d: number; first: number; last: number; moving: number; idle: number; starts: number }[] = [];
  let d = 0;
  let before = Number.NaN;
  for (const span of engineSpans(p, s)) {
    const started = span.from !== before;
    before = span.to;
    for (let a = span.from; a < span.to; ) {
      while (d + 2 < days.length && (days[d + 1] ?? 0) <= a) d += 1;
      const b = Math.min(span.to, days[d + 1] ?? span.to);
      let day = list.at(-1);
      if (day?.d !== d) {
        day = { d, first: a, last: b, moving: 0, idle: 0, starts: 0 };
        list.push(day);
      }
      day.last = b;
      if (span.idle) day.idle += b - a;
      else day.moving += b - a;
      if (started && a === span.from) day.starts += 1;
      a = b;
    }
  }
  return list.map((x) => [
    u.name, u.plate, zone.date(days[x.d] ?? 0), x.first, x.last, x.moving + x.idle, x.moving, x.idle, x.starts, null,
  ]);
}

function lastRow(u: ReportUnit, p: Points, s: Segments, x: Extras): Row {
  const who = [u.name, u.plate];
  const lastBad = x.bad.at(-1) ?? null;
  const i = p.length - 1;
  if (i < 0) {
    return [...who, null, null, null, null, null, null, null, null, x.t(lastBad === null ? 'Энэ хугацаанд мэдээлэл ирээгүй' : 'GPS байршил тогтоогоогүй')];
  }
  const t = p.t[i] ?? 0;
  const v = p.speed[i] ?? Number.NaN;
  const stop = s.stops.at(-1);
  const stopped = stop?.i1 === i;
  const ign = ignitionFault(p, u.ignition) === null ? p.ign[i] : -1;
  return [
    ...who, t, Math.max(0, x.until - t), x.t(stopped ? 'Зогссон' : v >= u.stop_speed ? 'Явж байсан' : 'Түр зогссон'),
    stopped ? (p.t[stop.i0] ?? null) : null, Number.isNaN(v) ? null : round(v, 1),
    ign === 1 ? x.t('Асаалттай') : ign === 0 ? x.t('Унтраалттай') : null, ...point(p, i),
    lastBad !== null && lastBad > t ? x.t('Үүнээс хойш GPS байршил тогтоогоогүй') : null,
  ];
}

/** Нийт дүнгийн мөр: `sum` баганыг нэмнэ, дээд хурд — хамгийн их, дундаж хурд — холбоотой зай / холбоотой хугацаа. */
export class Totals {
  readonly #sum: number[];
  #any = false;
  constructor(
    private readonly def: TableDef,
    private readonly t: T = MN,
  ) {
    this.#sum = def.columns.map(() => 0);
  }
  add(row: Row): void {
    this.#any = true;
    this.def.columns.forEach((col, i) => {
      const v = row[i];
      if (typeof v !== 'number') return;
      if (col.key === 'max') this.#sum[i] = Math.max(this.#sum[i] ?? 0, v);
      else this.#sum[i] = (this.#sum[i] ?? 0) + v;
    });
  }
  row(): Row | null {
    if (!this.#any || this.def.sum.length === 0) return null;
    const at = (key: string): number => this.#sum[this.def.columns.findIndex((x) => x.key === key)] ?? 0;
    return this.def.columns.map((col, i) => {
      const v = this.#sum[i] ?? 0;
      if (i === 0) return this.t('Нийт');
      if (col.key === 'max') return round(v, 1);
      if (col.key === 'avg') return average(at('km') - at('silent_km'), at('drive') || at('duration') - at('silent'), null);
      // Нийт дүнгийн зөрүү: харагдаж буй хоёр нийлбэрийн зөрүү.
      if (col.key === 'diff_km') return km(at('km') - at('prev_km'));
      if (col.key === 'pct') return percent(at('km'), at('prev_km'));
      if (!this.def.sum.includes(col.key)) return null;
      return col.type === 'km' ? km(v) : col.type === 'value' ? round(v, 2) : v;
    });
  }
}
