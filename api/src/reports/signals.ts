// Хурд хэтрэлт, геозонд очсон, асаалт, холболтын тасралт (ADR-0020 §2, 2-р PR). Цэвэр тооцоо: мөр болгох нь tables.ts.
import { ZONE_BUFFER_M } from '../alerts/evaluate';
import { type GeofenceShape, zoneDistanceM, zoneIndex } from '../alerts/zones';
import { distanceM, ignitionUnwired, MAX_PLAUSIBLE_KMH, type Points, type Run, type Segments, SILENT_MIN_MS, STOP_MAX_SPEED } from './segments';

const time = (p: Points, i: number): number => p.t[i] ?? 0;

/** Аяллын зайн хуримтлал: `cum[b] - cum[a]` — a-аас b хүртэл явсан км. Зогсолтын доторх GPS-ийн хэлбэлзэл орохгүй. */
export function cumulativeKm(p: Points, s: Segments): Float64Array {
  const cum = new Float64Array(p.length);
  let t = 0;
  for (let k = 1; k < p.length; k++) {
    while (t < s.trips.length && (s.trips[t]?.i1 ?? 0) < k) t += 1;
    const trip = s.trips[t];
    const moving = trip !== undefined && k > trip.i0;
    cum[k] = (cum[k - 1] ?? 0) + (moving ? distanceM(p, k - 1, k) / 1000 : 0);
  }
  return cum;
}

export interface Speeding extends Run {
  max: number;
}
/** Хязгаараас дээш дараалсан ≥ 2 цэг. Ганц цэг ихэвчлэн GPS-ийн алдаа. Мэдээлэл ≥ 5 мин тасарвал хэтрэлт тасарна. */
export function speeding(p: Points, limitKmh: number): Speeding[] {
  const out: Speeding[] = [];
  let open: Speeding | null = null;
  let last = -1;
  const close = (): void => {
    if (open && open.i1 > open.i0) out.push(open);
    open = null;
  };
  for (let k = 0; k < p.length; k++) {
    // Float32-оор хадгалсан яг 80 км/ц 80.00003 болж ирдэг.
    const v = Math.round((p.speed[k] ?? Number.NaN) * 10) / 10;
    // Хурдгүй цэг, GPS-ийн үсрэлт: хэтэрсэн ч, хэтрээгүй ч гэж хэлэхгүй.
    if (Number.isNaN(v) || v > MAX_PLAUSIBLE_KMH) continue;
    if (last >= 0 && time(p, k) - time(p, last) >= SILENT_MIN_MS) close();
    last = k;
    if (v <= limitKmh) close();
    else if (open === null) open = { i0: k, i1: k, max: v };
    else open = { i0: (open).i0, i1: k, max: Math.max((open).max, v) };
  }
  close();
  return out;
}

export interface ReportZone extends GeofenceShape {
  name: string;
}
export interface Visit extends Run {
  zone: string;
  /** Хугацааны эхэнд аль хэдийн дотор байсан, төгсгөлд дотор хэвээр. */
  fromStart: boolean;
  toEnd: boolean;
}
/** Геозонуудыг нэг удаа индексжүүлж, машин бүрд дахин хэрэглэнэ. Орох: дотор. Гарах: хилээс 50 м-ээс цааш (дүрэмтэй ижил). */
export function visitFinder(zones: readonly ReportZone[]): (p: Points) => Visit[] {
  const near = zoneIndex(zones, ZONE_BUFFER_M) as (at: { lat: number; lon: number }) => readonly ReportZone[];
  return (p) => {
    const out: Visit[] = [];
    if (zones.length === 0) return out;
    const open = new Map<ReportZone, number>();
    const leave = (z: ReportZone, k: number): void => {
      const i0 = open.get(z) ?? k;
      open.delete(z);
      // Холбоогүй байхдаа гарсан бол яг хэзээ гарсныг мэдэхгүй: дотор байсан сүүлийн цэгээр.
      const i1 = time(p, k) - time(p, k - 1) >= SILENT_MIN_MS ? k - 1 : k;
      out.push({ zone: z.name, i0, i1, fromStart: i0 === 0, toEnd: false });
    };
    for (let k = 0; k < p.length; k++) {
      const at = { lat: p.lat[k] ?? 0, lon: p.lon[k] ?? 0 };
      const list = near(at);
      for (const z of open.keys()) if (!list.includes(z)) leave(z, k);
      for (const z of list) {
        const d = zoneDistanceM(z, at, ZONE_BUFFER_M);
        if (d <= 0) {
          if (!open.has(z)) open.set(z, k);
        } else if (d > ZONE_BUFFER_M && open.has(z)) leave(z, k);
      }
    }
    for (const [z, i0] of open) out.push({ zone: z.name, i0, i1: p.length - 1, fromStart: i0 === 0, toEnd: true });
    return out.sort((a, b) => a.i0 - b.i0 || a.zone.localeCompare(b.zone));
  };
}

/** Асаалтын мэдээллийг яагаад ашиглах боломжгүй: худал 0 цаг биш, шалтгааныг нь бичнэ. */
export type IgnitionFault = 'off' | 'silent' | 'unwired';
export function ignitionFault(p: Points, sensor: boolean): IgnitionFault | null {
  if (!sensor) return 'off';
  if (!p.ign.some((g) => g >= 0)) return 'silent';
  return ignitionUnwired(p) ? 'unwired' : null;
}

export interface EngineSpan {
  from: number;
  to: number;
  idle: boolean;
}
/**
 * Хөдөлгүүр асаалттай үе. Асаалтгүй ирсэн бичлэгт сүүлийн мэдэгдсэн утга 5 минут хүртэл хүчинтэй. Мэдээлэл ≥ 5 мин
 * тасарсан үеийг тооцохгүй: асаалттай байсан эсэх нь мэдэгдэхгүй.
 */
export function engineSpans(p: Points, s: Segments): EngineSpan[] {
  const still = [...s.stops, ...s.shortStops].sort((a, b) => a.i0 - b.i0);
  const out: EngineSpan[] = [];
  let on = false;
  let knownAt = Number.NEGATIVE_INFINITY;
  let r = 0;
  for (let k = 0; k + 1 < p.length; k++) {
    const a = time(p, k);
    const b = time(p, k + 1);
    const g = p.ign[k];
    if (g === 0 || g === 1) {
      on = g === 1;
      knownAt = a;
    }
    if (!on || a - knownAt >= SILENT_MIN_MS || b - a >= SILENT_MIN_MS || b <= a) continue;
    while (r < still.length && (still[r]?.i1 ?? 0) <= k) r += 1;
    const idle = (still[r]?.i0 ?? Number.POSITIVE_INFINITY) <= k;
    const prev = out.at(-1);
    if (prev?.to === a && prev.idle === idle) prev.to = b;
    else out.push({ from: a, to: b, idle });
  }
  return out;
}

/** Зогсож буй төхөөрөмж цагт нэг илгээдэг нь хэвийн. */
export const PARKED_GAP_MS = 2 * 3_600_000;
export interface Gap {
  /** Тасрахын өмнөх, сэргэсэн цэг; null — хугацааны гадна. */
  i0: number | null;
  i1: number | null;
  from: number;
  to: number;
  moving: boolean;
  /** Энэ хооронд ирсэн, байршилгүй бичлэгийн тоо: төхөөрөмж холбоотой, GPS нь ажиллаагүй. */
  noFix: number;
}
/** `from`…`until`: тайлангийн хугацаа, `until` нь одоогоос хойш биш. `bad` — байршил нь хүчингүй бичлэгийн цаг, өсөхөөр. */
export function gaps(p: Points, bad: Float64Array, from: number, until: number): Gap[] {
  const out: Gap[] = [];
  const add = (i0: number | null, i1: number | null, a: number, b: number): void => {
    const ms = b - a;
    const moving = i0 !== null && i1 !== null && ms >= SILENT_MIN_MS && (distanceM(p, i0, i1) / ms) * 3600 >= STOP_MAX_SPEED;
    if (ms < (moving ? SILENT_MIN_MS : PARKED_GAP_MS)) return;
    out.push({ i0, i1, from: a, to: b, moving, noFix: lowerBound(bad, b) - lowerBound(bad, a) });
  };
  if (p.length === 0) {
    add(null, null, from, until);
    return out;
  }
  add(null, 0, from, time(p, 0));
  for (let k = 1; k < p.length; k++) add(k - 1, k, time(p, k - 1), time(p, k));
  add(p.length - 1, null, time(p, p.length - 1), until);
  return out;
}
function lowerBound(a: Float64Array, v: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((a[mid] ?? 0) < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
