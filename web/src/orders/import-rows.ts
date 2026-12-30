// Хүснэгтийн мөр → захиалга: баганыг нэрээр нь таньж, огноо, цаг, тоо, байршлыг хөрвүүлнэ. Эргэлзээтэйг таамаглахгүй.
import { t as tr } from '@/i18n/t';
import { parseCoordinates } from '@/places/places-api';
import { DAY_END, DAY_START, zonedIso } from './order-time';
import type { Location, OrderInput, StopInput } from './orders-api';
import type { PlaceIndex } from './place-match';
import { type Cell, type Sheet, SheetError } from './sheet';

type Col =
  | 'external_id'
  | 'customer'
  | 'phone'
  | 'goods'
  | 'weight_kg'
  | 'volume_m3'
  | 'note'
  | 'address'
  | 'coords'
  | 'lat'
  | 'lon'
  | 'pickup'
  | 'date'
  | 'from'
  | 'to';
// i18n-raw: файлын баганын нэр, дэлгэцийн хэлнээс хамаарахгүй
const NAMES: Record<Col, string[]> = {
  external_id: ['код', 'захиалгын дугаар', 'захиалгын код', 'дугаар', 'order id', 'order no', 'external_id'],
  customer: ['харилцагч', 'хүлээн авагч', 'захиалагч', 'customer'],
  phone: ['утас', 'утасны дугаар', 'phone'],
  goods: ['ачаа', 'бараа', 'goods'],
  weight_kg: ['жин', 'жин кг', 'weight', 'weight_kg'],
  volume_m3: ['эзлэхүүн', 'эзлэхүүн м3', 'эзэлхүүн', 'эзэлхүүн м3', 'volume', 'volume_m3'],
  note: ['тэмдэглэл', 'тайлбар', 'note'],
  address: ['хүргэх хаяг', 'хаяг', 'цэг', 'хүргэх цэг', 'address'],
  coords: ['байршил', 'координат', 'өргөрөг, уртраг', 'байршил өргөрөг, уртраг', 'location'],
  lat: ['өргөрөг', 'lat', 'latitude'],
  lon: ['уртраг', 'lon', 'lng', 'longitude'],
  pickup: ['авах хаяг', 'авах цэг', 'pickup'],
  date: ['огноо', 'хүргэх огноо', 'date'],
  from: ['эхлэх цаг', 'цаг', 'хүргэх цаг', 'from'],
  to: ['дуусах цаг', 'to'],
};
const norm = (c: Cell): string =>
  String(c ?? '')
    .toLowerCase()
    .replace(/³/g, '3')
    .replace(/[*()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const LOOKUP = new Map((Object.keys(NAMES) as Col[]).flatMap((k) => NAMES[k].map((n) => [n, k] as const)));

export interface ImportRow {
  /** Excel дээрх мөрийн дугаар. */
  n: number;
  title: string;
  /** `null` — `errors`-той тул илгээхгүй. */
  body: Partial<OrderInput> | null;
  errors: string[];
  located: boolean;
}
export interface ImportRows {
  rows: ImportRow[];
  /** Танигдаагүй тул орохгүй багана. */
  ignored: string[];
}

const text = (c: Cell): string | null => String(c ?? '').trim() || null;
const pad = (n: number): string => String(n).padStart(2, '0');

/** Excel-ийн тоон огноо эсвэл бичвэр → `YYYY-MM-DD`; хоосон бол `null`, буруу бол `undefined`. */
export function readDate(c: Cell, date1904: boolean): string | null | undefined {
  if (c === null || text(c) === null) return null;
  let [y, m, d] = [0, 0, 0];
  if (typeof c === 'number') {
    const t = new Date(Date.UTC(1899, 11, 30) + (Math.floor(c) + (date1904 ? 1462 : 0)) * 86_400_000);
    if (Number.isNaN(t.getTime())) return undefined;
    [y, m, d] = [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()];
  } else {
    // «12/24/2026» шиг аль нь сар болох нь тодорхойгүй бичлэгийг авахгүй.
    const a = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[ T]+0?0:00(?::00)?)?\.?$/.exec(c.trim());
    const b = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(c.trim());
    if (a) [y, m, d] = [Number(a[1]), Number(a[2]), Number(a[3])];
    else if (b) [y, m, d] = [Number(b[3]), Number(b[2]), Number(b[1])];
  }
  const t = new Date(Date.UTC(y, m - 1, d));
  if (y < 2000 || y > 2100 || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return undefined;
  return `${String(y)}-${pad(m)}-${pad(d)}`;
}
function time(c: Cell): string | null | undefined {
  if (c === null || text(c) === null) return null;
  if (typeof c === 'number') {
    // Excel-ийн цаг нь өдрийн хэсэг; бүхэл тоо бол «9» гэж бичсэн цаг.
    const minutes = Number.isInteger(c) && c >= 1 && c <= 23 ? c * 60 : Math.round((c % 1) * 1440);
    return c < 0 || minutes >= 1440 ? undefined : `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
  }
  const m = /^(\d{1,2})(?:[:.](\d{2}))?(?::\d{2})?$/.exec(c.trim());
  if (!m || Number(m[1]) > 23 || Number(m[2] ?? 0) > 59) return undefined;
  return `${pad(Number(m[1]))}:${m[2] ?? '00'}`;
}
function amount(c: Cell): number | null | undefined {
  if (typeof c === 'number') return c;
  const s = text(c)
    ?.replace(/(кг|kg|м3|м³|m3)\.?$/i, '')
    .replace(/[\s\u00a0]/g, '');
  if (!s) return null;
  const n = Number(/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
}

const LIMITS = [
  ['external_id', 128, tr('Код')],
  ['customer', 200, tr('Харилцагч')],
  ['phone', 64, tr('Утас')],
  ['goods', 1000, tr('Ачаа')],
  ['note', 2000, tr('Тэмдэглэл')],
] as const;

export function toOrders(sheet: Sheet, places: PlaceIndex, tz: string): ImportRows {
  const headAt = sheet.rows.slice(0, 20).findIndex((r) => r.cells.some((c) => LOOKUP.get(norm(c)) === 'address'));
  const head = sheet.rows[headAt];
  if (!head) throw new SheetError(tr('«Хүргэх хаяг» гэсэн багана олдсонгүй. Загвар файлыг татаж үзнэ үү'));
  const cols = new Map<Col, number>();
  const ignored: string[] = [];
  head.cells.forEach((c, i) => {
    const k = LOOKUP.get(norm(c));
    if (k && !cols.has(k)) cols.set(k, i);
    else if (text(c)) ignored.push(String(c).trim());
  });
  const seen = new Map<string, number>();

  const rows = sheet.rows.slice(headAt + 1).map(({ n, cells }): ImportRow => {
    const get = (k: Col): Cell => cells[cols.get(k) ?? -1] ?? null;
    const errors: string[] = [];
    // Файлд байхгүй баганыг илгээхгүй: шинэчлэхэд бүртгэлтэй утга хэвээр үлдэнэ.
    const body: Partial<OrderInput> = {};
    for (const [k, max, label] of LIMITS) {
      if (!cols.has(k)) continue;
      const v = text(get(k));
      if (v && v.length > max) errors.push(tr('{0} {1} тэмдэгтээс урт', label, String(max)));
      body[k] = v;
    }
    for (const [k, max, label] of [
      ['weight_kg', 1_000_000, tr('Жин')],
      ['volume_m3', 10_000, tr('Эзлэхүүн')],
    ] as const) {
      if (!cols.has(k)) continue;
      const v = amount(get(k));
      if (v === undefined || (v !== null && (v < 0 || v > max)))
        errors.push(tr('{0} буруу: {1}', label, String(get(k))));
      else body[k] = v === 0 ? null : v;
    }
    const code = body.external_id;
    if (code) {
      const before = seen.get(code);
      if (before) errors.push(tr('Код {0}-р мөртэй давхардсан', String(before)));
      else seen.set(code, n);
    }

    let location: Location | null = null;
    const [lat, lon, coords] = [text(get('lat')), text(get('lon')), text(get('coords'))];
    const pair = coords ?? (lat || lon ? `${(lat ?? '').replace(',', '.')}, ${(lon ?? '').replace(',', '.')}` : null);
    if (pair) {
      location = parseCoordinates(pair);
      if (!location) errors.push(tr('Байршил буруу: {0}', pair));
    }

    const day = readDate(get('date'), sheet.date1904);
    if (day === undefined) errors.push(tr('Огноо буруу: {0}. Жишээ: 2026-12-24', String(get('date'))));
    let [a, b] = [get('from'), get('to')];
    const range = typeof a === 'string' && b === null ? /^\s*([\d:.]+)\s*[-–—]\s*([\d:.]+)\s*$/.exec(a) : null;
    if (range) [a, b] = [range[1] ?? null, range[2] ?? null];
    const [from, to] = [time(a), time(b)];
    if (from === undefined || to === undefined) {
      errors.push(tr('Цаг буруу: {0}. Жишээ: 09:30', String((from === undefined ? a : b) ?? '')));
    } else if (day === null && (from || to)) errors.push(tr('Цаг бичсэн боловч огноо алга'));
    else if (from && to && from > to) errors.push(tr('Эхлэх цаг дуусах цагаас хойш байна'));
    const window =
      day && from !== undefined && to !== undefined
        ? {
            from: from || !to ? zonedIso(day, from ?? DAY_START, tz) : null,
            to: to || !from ? zonedIso(day, to ?? DAY_END, tz) : null,
          }
        : cols.has('date')
          ? { from: null, to: null }
          : {};

    const stop = (label: string, raw: string, at: Location | null, w: Pick<StopInput, 'from' | 'to'>): StopInput => {
      if (raw.length > 500) errors.push(tr('{0} 500 тэмдэгтээс урт', label));
      const place = at ? null : places.find(raw);
      return place ? { place_id: place.id, ...w } : { address: raw, ...(at ? { location: at } : {}), ...w };
    };
    const address = text(get('address'));
    if (!address) errors.push(tr('Хүргэх хаяг алга'));
    const dropoff = stop(tr('Хүргэх хаяг'), address ?? '', location, window);
    if (cols.has('pickup')) {
      const from_ = text(get('pickup'));
      body.pickup = from_ ? stop(tr('Авах хаяг'), from_, null, {}) : null;
    }
    return {
      n,
      title: [body.customer, address].filter(Boolean).join(' · ') || '—',
      body: errors.length > 0 ? null : { ...body, dropoff },
      errors,
      located: dropoff.place_id !== undefined || dropoff.location !== undefined,
    };
  });
  if (rows.length === 0) throw new SheetError(tr('Гарчгийн мөрөөс өөр мөр алга'));
  return { rows, ignored };
}
