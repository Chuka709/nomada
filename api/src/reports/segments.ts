// Тайлангийн ганц тодорхойлолт (ADR-0020 §2): зогсолт, аялал, гүйлт. Вэбийн трекийн зогсолт (web/src/track/track-api.ts
// `findStops`) ижил дүрэмтэй; хоёуланг нь `schemas/report-segments/cases.json`-оор шалгана.

/** Нэг машины цэгүүд, цагаар өсөхөөр, давхардалгүй, зөвхөн чанар `OK`. */
export interface Points {
  length: number;
  /** Unix мс. */
  t: Float64Array;
  lat: Float64Array;
  lon: Float64Array;
  /** км/ц; мэдэгдэхгүй бол NaN. */
  speed: Float32Array;
  /** 1 асаалттай, 0 унтраалттай, -1 мэдэгдэхгүй. */
  ign: Int8Array;
}

export const SHORT_STOP_MIN_MS = 30_000;
export const STOP_MAX_SPEED = 3;
/** Машины босго (`units.stop_min_minutes`, `stop_speed_kmh`). */
export interface StopRule {
  minMinutes: number;
  speedKmh: number;
}
export const DEFAULT_STOP: StopRule = { minMinutes: 5, speedKmh: STOP_MAX_SPEED };
/** Ийм удаан мэдээлэлгүй хөдөлсөн бол «холбоогүй хөдөлгөөн». Богино завсар ердийн цэгийн зай. */
export const SILENT_MIN_MS = 5 * 60_000;
/** Үүнээс их хурд авто машинд бодитой биш, GPS-ийн үсрэлт: дээд хурдад орохгүй (бодит өгөгдөлд 327 км/ц тохиолдсон). */
export const MAX_PLAUSIBLE_KMH = 200;
const STOP_RADIUS_M = 150;
const QUIET_GAP_MS = 2 * 60_000;
const MERGE_MS = 2 * 60_000;
const MERGE_M = 50;

export interface Run {
  /** Эхний ба сүүлийн цэгийн индекс. */
  i0: number;
  i1: number;
}
export type Cut = 'start' | 'end' | 'both' | null;
export interface Trip extends Run {
  km: number;
  /** `km`-ийн доторх, мэдээлэл ≥ 5 мин тасарсан үед туулсан шулуун зай (доод үнэлгээ). */
  silentKm: number;
  silentMs: number;
  maxSpeed: number | null;
  shortStops: number;
  /** Тайлангийн хугацаанд эхлэл эсвэл төгсгөл нь ороогүй. */
  cut: Cut;
}
export interface Segments {
  /** ≥ `minMinutes`. */
  stops: Run[];
  /** 30 сек – `minMinutes`. */
  shortStops: Run[];
  trips: Trip[];
  /** Мэдээлэлгүй завсрын дундаж хурд үүнээс бага бол зогссон. */
  quietKmh: number;
}

const RAD = Math.PI / 180;
export function distanceM(p: Points, a: number, b: number): number {
  const la = (p.lat[a] ?? 0) * RAD;
  const lb = (p.lat[b] ?? 0) * RAD;
  const h =
    Math.sin((lb - la) / 2) ** 2 +
    Math.cos(la) * Math.cos(lb) * Math.sin((((p.lon[b] ?? 0) - (p.lon[a] ?? 0)) * RAD) / 2) ** 2;
  return 12_742_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}
const time = (p: Points, i: number): number => p.t[i] ?? 0;
export const spanMs = (p: Points, r: Run): number => time(p, r.i1) - time(p, r.i0);

const UNWIRED_SPEED = 20;
const UNWIRED_POINTS = 5;
/** Нэг ч удаа асаагүй мөртлөө явсан: асаалтын утас нь холбогдоогүй, «унтраалттай» нь бодит биш. */
export function ignitionUnwired(p: Points): boolean {
  let driven = 0;
  for (let i = 0; i < p.length; i++) {
    if (p.ign[i] === 1) return false;
    if (p.ign[i] === 0 && (p.speed[i] ?? 0) >= UNWIRED_SPEED) driven += 1;
  }
  return driven >= UNWIRED_POINTS;
}

/** Хөдөлгөөнгүй бүх хэсэг, хугацаа харгалзахгүй. */
const gapKmh = (p: Points, k: number): number => (distanceM(p, k - 1, k) / (time(p, k) - time(p, k - 1))) * 3600;
/**
 * k-1 → k нь холбоогүй явсан завсар уу. Аялал таслахгүй богино зогсоолын үеийн мэдээлэлгүй завсар (машины босго 5 минутаас
 * их үед) «холбоогүй явсан» биш: байрандаа байсан.
 */
export const silentGap = (p: Points, k: number, quietKmh: number): boolean =>
  time(p, k) - time(p, k - 1) >= SILENT_MIN_MS && gapKmh(p, k) >= quietKmh;

function stillRuns(p: Points, speedKmh: number, quietKmh: number): Run[] {
  const n = p.length;
  const wired = !ignitionUnwired(p);
  const still = (i: number): boolean => (p.speed[i] ?? Number.NaN) < speedKmh || (wired && p.ign[i] === 0);
  // Зогссон төхөөрөмж ховор илгээдэг: 2 мин+ завсрын дундаж хурд < `quietKmh` бол зогсолт.
  const quiet = (j: number): boolean => {
    if (j + 1 >= n) return false;
    return time(p, j + 1) - time(p, j) >= QUIET_GAP_MS && gapKmh(p, j + 1) < quietKmh;
  };
  const runs: Run[] = [];
  let i = 0;
  while (i < n) {
    if (!still(i) && !quiet(i)) {
      i += 1;
      continue;
    }
    let j = i;
    let anchor = i;
    while (j + 1 < n) {
      const k = j + 1;
      if (time(p, k) - time(p, j) >= QUIET_GAP_MS) {
        if (!quiet(j)) break;
        anchor = k;
      } else if (!still(k) || distanceM(p, anchor, k) >= STOP_RADIUS_M) {
        break;
      }
      j = k;
    }
    const prev = runs.at(-1);
    if (prev && time(p, i) - time(p, prev.i1) <= MERGE_MS && distanceM(p, prev.i1, i) < MERGE_M) prev.i1 = j;
    else runs.push({ i0: i, i1: j });
    i = j + 1;
  }
  return runs;
}

export function segment(p: Points, rule: StopRule = DEFAULT_STOP): Segments {
  // Машины босго өндөр ч 3-аас ихэсгэхгүй: тасарсан үед удаан явсан зам гүйлтээс алга болохгүй.
  const quietKmh = Math.min(rule.speedKmh, STOP_MAX_SPEED);
  const runs = stillRuns(p, rule.speedKmh, quietKmh);
  const minMs = rule.minMinutes * 60_000;
  const stops = runs.filter((r) => spanMs(p, r) >= minMs);
  const shortStops = runs.filter((r) => spanMs(p, r) >= SHORT_STOP_MIN_MS && spanMs(p, r) < minMs);
  const trips: Trip[] = [];
  const last = p.length - 1;
  let from = 0;
  let next = 0;
  for (let s = 0; s <= stops.length; s++) {
    const to = stops[s]?.i0 ?? last;
    if (to > from) {
      const t = trip(p, from, to, s === 0, s === stops.length, quietKmh);
      while (next < shortStops.length && (shortStops[next]?.i0 ?? 0) < to) {
        t.shortStops += 1;
        next += 1;
      }
      trips.push(t);
    }
    from = stops[s]?.i1 ?? last;
  }
  return { stops, shortStops, trips, quietKmh };
}

function trip(p: Points, i0: number, i1: number, openStart: boolean, openEnd: boolean, quietKmh: number): Trip {
  let m = 0;
  let silentM = 0;
  let silentMs = 0;
  let max = Number.NaN;
  for (let k = i0; k <= i1; k++) {
    const v = p.speed[k] ?? Number.NaN;
    if (v <= MAX_PLAUSIBLE_KMH && !(v <= max)) max = v;
    if (k === i0) continue;
    const d = distanceM(p, k - 1, k);
    const gap = time(p, k) - time(p, k - 1);
    m += d;
    if (silentGap(p, k, quietKmh)) {
      silentM += d;
      silentMs += gap;
    }
  }
  const cut = openStart ? (openEnd ? 'both' : 'start') : openEnd ? 'end' : null;
  return {
    i0,
    i1,
    km: m / 1000,
    silentKm: silentM / 1000,
    silentMs,
    maxSpeed: Number.isNaN(max) ? null : max,
    shortStops: 0,
    cut,
  };
}

export interface DayTotals {
  km: number;
  silentKm: number;
  /** Холбоотой явсан. Холбоогүй хугацаанд хэр удаан явсныг мэдэхгүй тул тусдаа: `silentMs`. */
  driveMs: number;
  silentMs: number;
  stopMs: number;
  maxSpeed: number | null;
  trips: number;
  stops: number;
  /** Энэ өдөр мэдээлэл байсан (эсвэл хоёр цэгийн завсар дамнасан). */
  covered: boolean;
}

/**
 * Өдрийн дүн. `days` — өдрүүдийн эхлэх мөч ба сүүлийн өдрийн төгсгөл (n + 1 утга). Шөнө дамнасан хэсгийн зай, хугацааг
 * цагаар нь хоёр өдөрт хуваана. Аялал, зогсолтын тоо эхэлсэн өдөртөө.
 */
export function daily(p: Points, s: Segments, days: readonly number[]): DayTotals[] {
  const out = days.slice(1).map<DayTotals>(() => ({
    km: 0,
    silentKm: 0,
    driveMs: 0,
    silentMs: 0,
    stopMs: 0,
    maxSpeed: null,
    trips: 0,
    stops: 0,
    covered: false,
  }));
  const dayOf = (ms: number): number => {
    let lo = 0;
    let hi = out.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((days[mid] ?? 0) <= ms) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  for (let i = 0; i < p.length; i++) {
    const d = out[dayOf(time(p, i))];
    if (d) d.covered = true;
  }
  const spread = (r: Run, moving: boolean): void => {
    for (let k = r.i0 + 1; k <= r.i1; k++) {
      const a = time(p, k - 1);
      const b = time(p, k);
      if (b <= a) continue;
      const km = moving ? distanceM(p, k - 1, k) / 1000 : 0;
      const silent = moving && silentGap(p, k, s.quietKmh);
      for (let d = dayOf(a), at = a; at < b && d < out.length; d++) {
        const end = Math.min(b, days[d + 1] ?? b);
        const o = out[d];
        if (o && end > at) {
          const share = (end - at) / (b - a);
          o.covered = true;
          if (moving) {
            o.km += km * share;
            if (silent) {
              o.silentKm += km * share;
              o.silentMs += end - at;
            } else {
              o.driveMs += end - at;
            }
          } else {
            o.stopMs += end - at;
          }
        }
        at = end;
      }
    }
  };
  for (const t of s.trips) {
    spread(t, true);
    const first = out[dayOf(time(p, t.i0))];
    if (first) first.trips += 1;
    for (let k = t.i0; k <= t.i1; k++) {
      const v = p.speed[k] ?? Number.NaN;
      const o = out[dayOf(time(p, k))];
      if (o && v <= MAX_PLAUSIBLE_KMH && (o.maxSpeed === null || v > o.maxSpeed)) o.maxSpeed = v;
    }
  }
  for (const r of s.stops) {
    spread(r, false);
    const first = out[dayOf(time(p, r.i0))];
    if (first) first.stops += 1;
  }
  return out;
}
