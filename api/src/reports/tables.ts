// Тайлангийн хүснэгтүүд: багана нэг удаа тодорхойлогдож, вэб, XLSX, CSV бүгд үүнээс зурна.
import { type Cut, daily, distanceM, type Points, segment, spanMs, type Trip } from './segments';
import type { Zone } from './zone';

export const TABLES = ['summary', 'daily', 'trips', 'stops', 'short_stops', 'unfinished_trips'] as const;
export type TableKey = (typeof TABLES)[number];

/** `time` — Unix мс, `duration` — мс, `point` — `lat, lon` текст, `date` — `YYYY-MM-DD`. */
export type ColumnType = 'text' | 'time' | 'date' | 'duration' | 'km' | 'speed' | 'int' | 'point';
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
  c('start_point', 'Эхэлсэн цэг', 'point'),
  c('end_point', 'Дууссан цэг', 'point'),
];
const STOP = [
  ...UNIT,
  c('start', 'Эхэлсэн', 'time'),
  c('end', 'Дууссан', 'time'),
  c('duration', 'Хугацаа', 'duration'),
  c('point', 'Байршил', 'point'),
];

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
};

export interface ReportUnit {
  id: string;
  name: string;
  plate: string | null;
  /** Асаалтын мэдрэгч найдвартай эсэх. */
  ignition: boolean;
}

const CUT: Record<Exclude<Cut, null>, string> = {
  start: 'Эхлэл нь тайлангийн хугацаанаас өмнө',
  end: 'Төгсгөл нь хараахан ирээгүй',
  both: 'Эхлэл, төгсгөл хоёулаа хугацаанаас гадуур',
};
const HOUR = 3_600_000;
const round = (v: number, d: number): number => Math.round(v * 10 ** d) / 10 ** d;
const km = (v: number): number => round(v, 2);
const speed = (v: number | null): number | null => (v === null ? null : round(v, 1));
/** Дундаж хурд зөвхөн холбоотой хэсгээр. Богино аялалд GPS-ийн цагийн алдаанаас дундаж нь дээд хурдаас их гарч болно: дээд хурдаар хязгаарлана. */
function average(kilometres: number, ms: number, max: number | null): number | null {
  if (ms <= 0) return null;
  const v = kilometres / (ms / HOUR);
  return round(max === null ? v : Math.min(v, max), 1);
}
const point = (p: Points, i: number): string => `${(p.lat[i] ?? 0).toFixed(5)}, ${(p.lon[i] ?? 0).toFixed(5)}`;
/** Зогсолтын доторх GPS-ийн хэлбэлзэл биш, бодит шилжилт (ачуулсан, төхөөрөмж унтраалттай явсан). */
const MOVED_MIN_M = 500;

/** Нэг машины бүх хүснэгтийн мөр. */
export function unitRows(
  u: ReportUnit,
  p: Points,
  zone: Zone,
  days: readonly number[],
  wanted: ReadonlySet<TableKey>,
): Partial<Record<TableKey, Row[]>> {
  const s = segment(p);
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

  if (wanted.has('summary')) {
    const t = totals(perDay);
    out.summary = [
      // Мэдээлэлгүй машиныг орхихгүй: 0 биш, хоосон утгатай мөр.
      t.any
        ? [...who, ...t.row, perDay.filter((d) => d.covered).length, at(p.length - 1)]
        : [...who, null, null, null, null, null, null, null, null, null, 0, null],
    ];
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
      t.shortStops, point(p, t.i0), point(p, t.i1),
    ];
  };
  if (wanted.has('trips')) out.trips = s.trips.map(tripRow);
  if (wanted.has('unfinished_trips')) {
    out.unfinished_trips = s.trips.flatMap((t) => (t.cut === null ? [] : [[...tripRow(t), CUT[t.cut]]]));
  }
  if (wanted.has('stops')) {
    out.stops = s.stops.map((r) => {
      const moved = distanceM(p, r.i0, r.i1);
      return [...who, at(r.i0), at(r.i1), spanMs(p, r), point(p, r.i0), moved >= MOVED_MIN_M ? km(moved / 1000) : null];
    });
  }
  if (wanted.has('short_stops')) {
    out.short_stops = s.shortStops.map((r) => [...who, at(r.i0), at(r.i1), spanMs(p, r), point(p, r.i0)]);
  }
  return out;
}

/** Нийт дүнгийн мөр: `sum` баганыг нэмнэ, дээд хурд — хамгийн их, дундаж хурд — холбоотой зай / холбоотой хугацаа. */
export class Totals {
  readonly #sum: number[];
  #any = false;
  constructor(private readonly def: TableDef) {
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
    if (!this.#any) return null;
    const at = (key: string): number => this.#sum[this.def.columns.findIndex((x) => x.key === key)] ?? 0;
    return this.def.columns.map((col, i) => {
      const v = this.#sum[i] ?? 0;
      if (i === 0) return 'Нийт';
      if (col.key === 'max') return round(v, 1);
      if (col.key === 'avg') return average(at('km') - at('silent_km'), at('drive') || at('duration') - at('silent'), null);
      if (!this.def.sum.includes(col.key)) return null;
      return col.type === 'km' ? km(v) : v;
    });
  }
}
