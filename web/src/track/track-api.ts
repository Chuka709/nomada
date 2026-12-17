// M01 «Трек»: `/v1/units/{id}/track`-аас цэгүүдийг cursor-оор татаж, тоглуулагчид хэрэгтэй багц массив болгоно
// (250k цэгт объект биш — Float64Array). Хугацааны хүрээ, статистик, тоглуулагчийн байрлалын тооцоо энд —
// React-гүй, тестлэгдэхүйц.
import { z } from 'zod';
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
const Page = z.object({ data: z.array(Point), next_cursor: z.string().nullable() });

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

/** Хугацааны хүрээний цэгүүдийг бүгдийг (хуудсаар) татна. `onProgress` — ачаалсан цэгийн тоо. */
export async function loadTrack(
  unitId: string,
  from: Date,
  to: Date,
  opts: { fetchFn?: typeof fetch; onProgress?: (n: number) => void; signal?: AbortSignal } = {},
): Promise<Track> {
  const fetchFn = opts.fetchFn ?? fetch;
  const pts: z.infer<typeof Point>[] = [];
  let cursor: string | null = null;
  let pages = 0;
  for (;;) {
    const q = new URLSearchParams({ from: from.toISOString(), to: to.toISOString(), limit: String(TRACK_PAGE) });
    if (cursor) q.set('after', cursor);
    let res: Response;
    try {
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      res = await fetchFn(`/api/v1/units/${encodeURIComponent(unitId)}/track?${q.toString()}`, {
        signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
        cache: 'no-store',
      });
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      throw new TrackError('Сүлжээ эсвэл хугацаа хэтэрсэн. Дахин оролдоно уу', 0);
    }
    const block = await tenantBlockOf(res.clone());
    if (block) throw new TenantBlockedError(block);
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const fallback =
        res.status === 404
          ? 'Машин олдсонгүй эсвэл харах эрх танд алга'
          : res.status === 503
            ? 'Түүхийн сан түр ажиллахгүй байна. Хэсэг хугацааны дараа дахин оролдоно уу'
            : `HTTP ${String(res.status)}`;
      throw new TrackError(messageOf(body) ?? fallback, res.status);
    }
    const page = Page.safeParse(body);
    if (!page.success) throw new TrackError('Хариуны хэлбэр буруу', 0);
    pts.push(...page.data.data);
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
  { key: 'today', label: 'Өнөөдөр' },
  { key: 'yesterday', label: 'Өчигдөр' },
  { key: 'day', label: 'Сүүлийн 24 цаг' },
  { key: 'week', label: 'Сүүлийн 7 хоног' },
];

/** Хөтчийн цагийн бүсээр (диспетчерийн өдөр). */
export function presetRange(preset: Preset, now: Date): { from: Date; to: Date } {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  switch (preset) {
    case 'today':
      return { from: midnight, to: now };
    case 'yesterday':
      return { from: new Date(midnight.getFullYear(), midnight.getMonth(), midnight.getDate() - 1), to: midnight };
    case 'day':
      return { from: new Date(now.getTime() - 24 * 3600_000), to: now };
    case 'week':
      return { from: new Date(now.getTime() - 7 * 24 * 3600_000), to: now };
  }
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

export function trackStats(tr: Track): TrackStats {
  let d = 0;
  let max = -1;
  for (let i = 0; i < tr.length; i++) {
    const s = tr.speed[i] ?? Number.NaN;
    if (s > max) max = s;
    if (i > 0) d += haversineKm(tr.lat[i - 1] ?? 0, tr.lon[i - 1] ?? 0, tr.lat[i] ?? 0, tr.lon[i] ?? 0);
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

/** Хурдны ангилал — шугамын өнгө (0: < 60, 1: 60–90, 2: > 90 км/ц, -1: мэдэгдэхгүй). */
export const speedBand = (s: number): number => (Number.isNaN(s) ? -1 : s < 60 ? 0 : s <= 90 ? 1 : 2);

/**
 * Шугамыг хурдны ангиллаар хэсэглэнэ: (i → i+1) хэрчмийн ангилал нь i+1 цэгийн хурд. Ижил ангилалтай дараалсан
 * хэрчмүүд нэг LineString (хил дээрх цэг хоёуланд нь — шугам тасрахгүй).
 */
export function speedSegments(tr: Track): GeoJSON.FeatureCollection<GeoJSON.LineString, { band: number }> {
  const features: GeoJSON.Feature<GeoJSON.LineString, { band: number }>[] = [];
  let coords: [number, number][] = [];
  let band = Number.NaN;
  for (let k = 0; k + 1 < tr.length; k++) {
    const b = speedBand(tr.speed[k + 1] ?? Number.NaN);
    if (b !== band) {
      if (coords.length >= 2) features.push(line(coords, band));
      coords = [[tr.lon[k] ?? 0, tr.lat[k] ?? 0]];
      band = b;
    }
    coords.push([tr.lon[k + 1] ?? 0, tr.lat[k + 1] ?? 0]);
  }
  if (coords.length >= 2) features.push(line(coords, band));
  return { type: 'FeatureCollection', features };
}

const line = (
  coordinates: [number, number][],
  band: number,
): GeoJSON.Feature<GeoJSON.LineString, { band: number }> => ({
  type: 'Feature',
  properties: { band },
  geometry: { type: 'LineString', coordinates },
});
