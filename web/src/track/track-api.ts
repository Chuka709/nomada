// M01 «Трек»: `/v1/units/{id}/track`-аас цэгүүдийг cursor-оор татаж, тоглуулагчид хэрэгтэй багц массив болгоно
// (250k цэгт объект биш — Float64Array). Хугацааны хүрээ, статистик, тоглуулагчийн байрлалын тооцоо энд —
// React-гүй, тестлэгдэхүйц.
import { httpText } from '@/ui/http-text';
import { t as tr } from '@/i18n/t';
import { z } from 'zod';
import { addDays, dateTime, userZone, zonedMs } from '@/ui/zone';
import { REQUEST_TIMEOUT_MS, TenantBlockedError, tenantBlockOf } from '@/units/load-states';

/** Нэг хүсэлтийн цэг (API-ийн дээд хязгаар). */
export const TRACK_PAGE = 10_000;
/** 31 хоног ≈ 250k цэг — 50 хуудаснаас их бол тасална (ховор, их давтамжтай төхөөрөмж). */
export const TRACK_MAX_PAGES = 50;

export class TrackError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'TrackError';
  }
}

const Point = z.object({
  device_time: z.string(),
  position: z.object({
    lat: z.number(),
    lon: z.number(),
    speed_kmh: z.number().nullable(),
  }),
  ignition: z.boolean().nullable(),
});
const Page = z.object({
  data: z.array(Point),
  next_cursor: z.string().nullable(),
  stop_rule: z.object({ min_minutes: z.number(), speed_kmh: z.number() }).optional(),
});
/** Машины зогсолтын босго (тайлантай ижил). */
export interface StopRule {
  minMinutes: number;
  speedKmh: number;
}
export const DEFAULT_STOP: StopRule = { minMinutes: 5, speedKmh: 3 };

export interface Track {
  /** Unix мс, өсөхөөр. */
  t: Float64Array;
  lat: Float64Array;
  lon: Float64Array;
  /** км/ц; мэдэгдэхгүй бол NaN. */
  speed: Float32Array;
  /** 1 асаалттай, 0 унтарсан, -1 мэдэгдэхгүй. */
  ign: Int8Array;
  length: number;
  /** TRACK_MAX_PAGES-д хүрч тасарсан. */
  truncated: boolean;
  stopRule?: StopRule;
}

const messageOf = (body: unknown): string | null => {
  const r = z
    .union([
      z.object({ detail: z.string() }).transform((x) => x.detail),
      z.object({ error: z.object({ message: z.string() }) }).transform((x) => x.error.message),
    ])
    .safeParse(body);
  return r.success ? r.data.slice(0, 300) : null;
};

/** Түүхийн API-ийн нэг хүсэлт: хугацааны хязгаар, цуцлалт, алдааг `TrackError` / `TenantBlockedError` болгоно. */
export async function getTrackJson(
  path: string,
  unavailable: string,
  opts: { fetchFn?: typeof fetch; signal?: AbortSignal },
): Promise<unknown> {
  let res: Response;
  try {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    res = await (opts.fetchFn ?? fetch)(path, {
      signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
      cache: 'no-store',
    });
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    throw new TrackError(tr('Сүлжээ эсвэл хугацаа хэтэрсэн. Дахин оролдоно уу'), 0);
  }
  const block = await tenantBlockOf(res.clone());
  if (block) throw new TenantBlockedError(block);
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const fallback =
      res.status === 404
        ? tr('Машин олдсонгүй эсвэл харах эрх танд алга')
        : res.status === 503
          ? unavailable
          : httpText(res.status);
    throw new TrackError(messageOf(body) ?? fallback, res.status);
  }
  return body;
}

/** Хугацааны хүрээний цэгүүдийг бүгдийг (хуудсаар) татна. `onProgress` — ачаалсан цэгийн тоо. */
export async function loadTrack(
  unitId: string,
  from: Date,
  to: Date,
  opts: { fetchFn?: typeof fetch; onProgress?: (n: number) => void; signal?: AbortSignal } = {},
): Promise<Track> {
  const pts: z.infer<typeof Point>[] = [];
  let cursor: string | null = null;
  let pages = 0;
  let stopRule = DEFAULT_STOP;
  for (;;) {
    const q = new URLSearchParams({ from: from.toISOString(), to: to.toISOString(), limit: String(TRACK_PAGE) });
    if (cursor) q.set('after', cursor);
    const body = await getTrackJson(
      `/api/v1/units/${encodeURIComponent(unitId)}/track?${q.toString()}`,
      tr('Түүхийн сан түр ажиллахгүй байна. Хэсэг хугацааны дараа дахин оролдоно уу'),
      opts,
    );
    const page = Page.safeParse(body);
    if (!page.success) throw new TrackError(tr('Хариуны хэлбэр буруу'), 0);
    pts.push(...page.data.data);
    const rule = page.data.stop_rule;
    if (rule) stopRule = { minMinutes: rule.min_minutes, speedKmh: rule.speed_kmh };
    opts.onProgress?.(pts.length);
    cursor = page.data.next_cursor;
    pages += 1;
    if (!cursor || pages >= TRACK_MAX_PAGES) break;
  }
  const n = pts.length;
  const track: Track = {
    t: new Float64Array(n),
    lat: new Float64Array(n),
    lon: new Float64Array(n),
    speed: new Float32Array(n),
    ign: new Int8Array(n),
    length: n,
    truncated: cursor !== null,
    stopRule,
  };
  pts.forEach((p, i) => {
    track.t[i] = Date.parse(p.device_time);
    track.lat[i] = p.position.lat;
    track.lon[i] = p.position.lon;
    track.speed[i] = p.position.speed_kmh ?? Number.NaN;
    track.ign[i] = p.ignition === null ? -1 : p.ignition ? 1 : 0;
  });
  return track;
}

export type Preset = 'today' | 'yesterday' | 'day' | 'week';
export const PRESETS: readonly { key: Preset; label: string }[] = [
  { key: 'today', label: tr('Өнөөдөр') },
  { key: 'yesterday', label: tr('Өчигдөр') },
  { key: 'day', label: tr('Сүүлийн 24 цаг') },
  { key: 'week', label: tr('Сүүлийн 7 хоног') },
];

/** Өдөр нь хэрэглэгчийн цагийн бүсээр. */
export function presetRange(preset: Preset, now: Date, tz = userZone()): { from: Date; to: Date } {
  const today = dateTime(now.getTime(), tz).slice(0, 10);
  const midnight = new Date(zonedMs(today, '00:00:00', tz));
  switch (preset) {
    case 'today':
      return { from: midnight, to: now };
    case 'yesterday':
      return { from: new Date(zonedMs(addDays(today, -1), '00:00:00', tz)), to: midnight };
    case 'day':
      return { from: new Date(now.getTime() - 24 * 3600_000), to: now };
    case 'week':
      return { from: new Date(now.getTime() - 7 * 24 * 3600_000), to: now };
  }
}

/** `ms` агуулсан өдөр бүтнээрээ (өнөөдөр бол одоог хүртэл). */
export function dayOf(ms: number, now: Date, tz = userZone()): { from: Date; to: Date } {
  const day = dateTime(ms, tz).slice(0, 10);
  return {
    from: new Date(zonedMs(day, '00:00:00', tz)),
    to: new Date(Math.min(now.getTime(), zonedMs(addDays(day, 1), '00:00:00', tz))),
  };
}

const RAD = Math.PI / 180;
function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const a =
    Math.sin(((lat2 - lat1) * RAD) / 2) ** 2 +
    Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(((lon2 - lon1) * RAD) / 2) ** 2;
  return 12_742 * Math.asin(Math.min(1, Math.sqrt(a)));
}

export interface TrackStats {
  distanceKm: number;
  maxSpeed: number | null;
  durationMs: number;
}

/** Зогссон үеийн GPS-ийн хэлбэлзэл явсан зай биш: километр нь тайлан, машины хуудастай ижил гарна. */
export function trackStats(tr: Track, stops: readonly Stop[] = findStops(tr)): TrackStats {
  let d = 0;
  let max = -1;
  let next = 0;
  for (let i = 0; i < tr.length; i++) {
    const s = tr.speed[i] ?? Number.NaN;
    if (s > max) max = s;
    while (i > (stops[next]?.i1 ?? Infinity)) next += 1;
    // (i − 1 → i) хэрчим зогсолтын дотор.
    const still = i > (stops[next]?.i0 ?? Infinity);
    if (i > 0 && !still) d += haversineKm(tr.lat[i - 1] ?? 0, tr.lon[i - 1] ?? 0, tr.lat[i] ?? 0, tr.lon[i] ?? 0);
  }
  return {
    distanceKm: d,
    maxSpeed: max < 0 ? null : max,
    durationMs: tr.length > 1 ? (tr.t[tr.length - 1] ?? 0) - (tr.t[0] ?? 0) : 0,
  };
}

/** `t` мөчийн байрлал: хоёр цэгийн хооронд шугаман интерполяц; `i` — өмнөх цэгийн индекс. */
export function positionAt(tr: Track, t: number): { lat: number; lon: number; i: number } | null {
  const n = tr.length;
  if (n === 0) return null;
  const t0 = tr.t[0] ?? 0;
  if (t <= t0) return { lat: tr.lat[0] ?? 0, lon: tr.lon[0] ?? 0, i: 0 };
  if (t >= (tr.t[n - 1] ?? 0)) return { lat: tr.lat[n - 1] ?? 0, lon: tr.lon[n - 1] ?? 0, i: n - 1 };
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((tr.t[mid] ?? 0) <= t) lo = mid;
    else hi = mid;
  }
  const ta = tr.t[lo] ?? 0;
  const tb = tr.t[hi] ?? 0;
  const k = tb > ta ? (t - ta) / (tb - ta) : 0;
  const la = tr.lat[lo] ?? 0;
  const lb = tr.lat[hi] ?? 0;
  const oa = tr.lon[lo] ?? 0;
  const ob = tr.lon[hi] ?? 0;
  return { lat: la + (lb - la) * k, lon: oa + (ob - oa) * k, i: lo };
}

/** `raw` — зам дээр тааруулсан зурагт GPS-ээрээ үлдсэн хэсэг (тасархай). */
export interface SegmentProps {
  band: number;
  raw?: boolean;
}

/** Хурдны ангилал — шугамын өнгө (0: < 60, 1: 60–90, 2: > 90 км/ц, -1: мэдэгдэхгүй). */
export const speedBand = (s: number): number => (Number.isNaN(s) ? -1 : s < 60 ? 0 : s <= 90 ? 1 : 2);

/**
 * Шугамыг хурдны ангиллаар хэсэглэнэ: (i → i+1) хэрчмийн ангилал нь i+1 цэгийн хурд. Ижил ангилалтай дараалсан
 * хэрчмүүд нэг LineString (хил дээрх цэг хоёуланд нь — шугам тасрахгүй). `offRoad[i]` = 1 бол тэр хэрчим зам дээр
 * таараагүй (`raw`).
 */
export function speedSegments(
  tr: Track,
  offRoad?: Uint8Array,
): GeoJSON.FeatureCollection<GeoJSON.LineString, SegmentProps> {
  const features: GeoJSON.Feature<GeoJSON.LineString, SegmentProps>[] = [];
  let coords: [number, number][] = [];
  let band = Number.NaN;
  let raw = false;
  for (let k = 0; k + 1 < tr.length; k++) {
    const b = speedBand(tr.speed[k + 1] ?? Number.NaN);
    const r = offRoad?.[k] === 1;
    if (b !== band || r !== raw) {
      if (coords.length >= 2) features.push(line(coords, band, raw));
      coords = [[tr.lon[k] ?? 0, tr.lat[k] ?? 0]];
      band = b;
      raw = r;
    }
    coords.push([tr.lon[k + 1] ?? 0, tr.lat[k + 1] ?? 0]);
  }
  if (coords.length >= 2) features.push(line(coords, band, raw));
  return { type: 'FeatureCollection', features };
}

const line = (
  coordinates: [number, number][],
  band: number,
  raw: boolean,
): GeoJSON.Feature<GeoJSON.LineString, SegmentProps> => ({
  type: 'Feature',
  properties: raw ? { band, raw } : { band },
  geometry: { type: 'LineString', coordinates },
});

export interface Stop {
  /** Эхний ба сүүлийн цэгийн индекс. */
  i0: number;
  i1: number;
  start: number;
  end: number;
  lat: number;
  lon: number;
}

/** Мэдээлэлгүй завсрын дундаж хурдны дээд хязгаар: машины босго өндөр ч ихсэхгүй. */
const STOP_MAX_SPEED = 3;
/** Зогссон төхөөрөмж мэдээлэл ховор илгээдэг: энэ зайнаас бага шилжсэн цоорхой бол зогсолт. */
const STOP_GAP_M = 150;

/** Ийм урт мэдээлэлгүй завсар — зогссон төхөөрөмж ховор илгээдэг: дундаж хурдаар нь шийднэ. */
const STOP_GAP_MS = 2 * 60_000;
/** Ойрхон (≤ 50 м) хоёр зогсолтын хоорондох ийм богино «хөдөлгөөн» — GPS-ийн хурдны алдаа: нэгтгэнэ. */
const STOP_MERGE_MS = 2 * 60_000;
const STOP_MERGE_M = 50;

const UNWIRED_SPEED = 20;
const UNWIRED_POINTS = 5;
/** Нэг ч удаа асаагүй мөртлөө явсан: асаалтын утас нь холбогдоогүй, «унтраалттай» нь бодит биш. */
function ignitionUnwired(tr: Track): boolean {
  let driven = 0;
  for (let i = 0; i < tr.length; i++) {
    if (tr.ign[i] === 1) return false;
    if (tr.ign[i] === 0 && (tr.speed[i] ?? 0) >= UNWIRED_SPEED) driven += 1;
  }
  return driven >= UNWIRED_POINTS;
}

/**
 * Зогсолтууд (Wialon-ы «удаан зогсолт»-той тулгасан):
 * - хурд < 3 км/ц (эсвэл асаалт унтарсан), зогсолтын төв цэгээс 150 м дотор үлдсэн дараалсан цэгүүд;
 * - 2 мин+ мэдээлэлгүй завсар — дундаж хурд нь < 3 км/ц бол зогсолт (зогссон төхөөрөмж ховор илгээдэг, сүүлийн
 *   цэгийн хурд нь тоормослох мөчийнх байж болно; GPS хэдэн зуун метр «гүйж» болно), төв цэг завсрын дараах цэг
 *   болно. Хурдан хөдөлж байхдаа тасарсан холболт (дундаж ≥ 3 км/ц) зогсолт биш;
 * - 50 м дотор, 2 мин-аас богино завсартай зогсолтууд нэг болно.
 * 3 км/ц, 5 мин нь анхдагч: машины `stopRule`-ээр солигдоно (завсрын дундаж хурд 3-аас ихсэхгүй).
 * Төгсгөл — зогсолтод орсон сүүлийн цэг. Хурд мэдэгдэхгүй цэгийг хөдөлгөөнгүй гэж үзэхгүй.
 */
export function findStops(tr: Track, { minMinutes, speedKmh }: StopRule = tr.stopRule ?? DEFAULT_STOP): Stop[] {
  const quietKmh = Math.min(speedKmh, STOP_MAX_SPEED);
  const wired = !ignitionUnwired(tr);
  const still = (i: number): boolean => (tr.speed[i] ?? Number.NaN) < speedKmh || (wired && tr.ign[i] === 0);
  const distM = (a: number, b: number): number =>
    haversineKm(tr.lat[a] ?? 0, tr.lon[a] ?? 0, tr.lat[b] ?? 0, tr.lon[b] ?? 0) * 1000;
  // j → j+1 нь 2 мин+ завсар, дундаж хурд < 3 км/ц.
  const quietGap = (j: number): boolean => {
    const gapMs = (tr.t[j + 1] ?? 0) - (tr.t[j] ?? 0);
    return j + 1 < tr.length && gapMs >= STOP_GAP_MS && (distM(j, j + 1) / gapMs) * 3600 < quietKmh;
  };
  const runs: Stop[] = [];
  let i = 0;
  while (i < tr.length) {
    if (!still(i) && !quietGap(i)) {
      i += 1;
      continue;
    }
    let j = i;
    let anchor = i;
    while (j + 1 < tr.length) {
      const k = j + 1;
      if ((tr.t[k] ?? 0) - (tr.t[j] ?? 0) >= STOP_GAP_MS) {
        if (!quietGap(j)) break;
        anchor = k;
      } else if (!still(k) || distM(anchor, k) >= STOP_GAP_M) {
        break;
      }
      j = k;
    }
    const prev = runs.at(-1);
    if (prev && (tr.t[i] ?? 0) - prev.end <= STOP_MERGE_MS && distM(prev.i1, i) < STOP_MERGE_M) {
      prev.i1 = j;
      prev.end = tr.t[j] ?? 0;
    } else {
      runs.push({ i0: i, i1: j, start: tr.t[i] ?? 0, end: tr.t[j] ?? 0, lat: tr.lat[i] ?? 0, lon: tr.lon[i] ?? 0 });
    }
    i = j + 1;
  }
  return runs.filter((s) => s.end - s.start >= minMinutes * 60_000);
}

/**
 * Хурдны графикийн SVG path (`w`×`h`): цагийг `buckets` хэсэгт хувааж хэсэг бүрийн дээд хурдыг авна (250k цэгт ч
 * хурдан). Хурд мэдэгдэхгүй хэсэг — 0.
 */
export function speedPath(
  tr: Track,
  w: number,
  h: number,
  buckets = 400,
  /** Нийтлэг цагийн тэнхлэг (олон машин); өгөөгүй бол замын өөрийнх нь хүрээ. */
  range: { start: number; end: number } = { start: tr.t[0] ?? 0, end: tr.t[tr.length - 1] ?? 0 },
): { d: string; max: number } {
  if (tr.length < 2) return { d: '', max: 0 };
  const t0 = range.start;
  const span = Math.max(1, range.end - t0);
  const vals = new Float32Array(buckets);
  for (let i = 0; i < tr.length; i++) {
    const s = tr.speed[i] ?? Number.NaN;
    if (Number.isNaN(s)) continue;
    const b = Math.min(buckets - 1, Math.floor((((tr.t[i] ?? 0) - t0) / span) * buckets));
    if (s > (vals[b] ?? 0)) vals[b] = s;
  }
  let max = 0;
  for (const v of vals) if (v > max) max = v;
  const top = Math.max(max, 60);
  const pts: string[] = [`M0 ${String(h)}`];
  for (let b = 0; b < buckets; b++) {
    const x = ((b + 0.5) / buckets) * w;
    const y = h - ((vals[b] ?? 0) / top) * h;
    pts.push(`L${x.toFixed(1)} ${y.toFixed(1)}`);
  }
  pts.push(`L${String(w)} ${String(h)} Z`);
  return { d: pts.join(' '), max };
}
