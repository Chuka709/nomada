// Зам дээр тааруулсан зураас (`/v1/units/{id}/track/matched`, ADR-0018). Хэрчмүүдийг GPS-ийн замтай ижил бүтэцтэй
// `Track` болгоно: замын оройд цагийг хооронд нь хуваарилна — хурдны өнгө, тоглуулагч өөрчлөлтгүй ажиллана.
// Км, зогсолтыг эндээс тооцохгүй (GPS-ийн замаас).
import { t as tr } from '@/i18n/t';
import { z } from 'zod';
import { getTrackJson, type Track, TrackError } from './track-api';

/** 2000 цэгийн хуудас × 200 = 400k цэг (31 хоногийн трек ≈ 250k). */
const MAX_PAGES = 200;

const Piece = z.object({
  matched: z.boolean(),
  coordinates: z.array(z.tuple([z.number(), z.number()])),
  points: z.array(z.object({ device_time: z.string(), index: z.number().int().min(0) })),
});
export type Piece = z.infer<typeof Piece>;
const Page = z.object({ data: z.array(Piece), next_cursor: z.string().nullable() });

export interface MatchedTrack {
  track: Track;
  /** i → i+1 хэрчим зам дээр таараагүй (GPS-ээр) бол 1. */
  offRoad: Uint8Array;
}

/** `gps` замын хугацааг тааруулна. `onProgress` — 0–1. */
export async function loadMatched(
  unitId: string,
  gps: Track,
  opts: { fetchFn?: typeof fetch; onProgress?: (part: number) => void; signal?: AbortSignal } = {},
): Promise<MatchedTrack> {
  const start = gps.t[0] ?? 0;
  const end = gps.t[gps.length - 1] ?? 0;
  const pieces: Piece[] = [];
  let cursor: string | null = null;
  for (let n = 0; n < MAX_PAGES; n++) {
    const q = new URLSearchParams({ from: new Date(start).toISOString(), to: new Date(end + 1).toISOString() });
    if (cursor) q.set('after', cursor);
    const body = await getTrackJson(
      `/api/v1/units/${encodeURIComponent(unitId)}/track/matched?${q.toString()}`,
      tr('Замын үйлчилгээ түр ажиллахгүй байна'),
      opts,
    );
    const page = Page.safeParse(body);
    if (!page.success) throw new TrackError(tr('Хариуны хэлбэр буруу'), 0);
    pieces.push(...page.data.data);
    const reached = page.data.data.at(-1)?.points.at(-1)?.device_time;
    if (reached !== undefined) opts.onProgress?.((Date.parse(reached) - start) / Math.max(1, end - start));
    cursor = page.data.next_cursor;
    if (!cursor) return joinPieces(gps, pieces);
  }
  throw new TrackError(tr('Хэт олон цэг: богино хугацаа сонгоно уу'), 0);
}

export function joinPieces(gps: Track, pieces: readonly Piece[]): MatchedTrack {
  const t: number[] = [];
  const lat: number[] = [];
  const lon: number[] = [];
  const speed: number[] = [];
  const ign: number[] = [];
  const off: number[] = [];
  let g = 0;
  const push = (c: readonly [number, number], at: number, gi: number, offRoad: boolean): void => {
    // Хэрчим хоорондын холбоос (offRoad = true) зам дээр биш.
    if (t.length > 0) off.push(offRoad ? 1 : 0);
    t.push(at);
    lon.push(c[0]);
    lat.push(c[1]);
    speed.push(gps.speed[gi] ?? Number.NaN);
    ign.push(gps.ign[gi] ?? -1);
  };
  for (const p of pieces) {
    let prev: { index: number; ms: number } | null = null;
    for (const pt of p.points) {
      const ms = Date.parse(pt.device_time);
      while (g + 1 < gps.length && (gps.t[g] ?? 0) < ms) g++;
      const here = p.coordinates[pt.index];
      if (!here) continue;
      if (prev && pt.index > prev.index) {
        // Дундын оройд цагийг явсан зайгаар нь хуваарилна.
        const line = p.coordinates.slice(prev.index, pt.index + 1);
        const kx = Math.cos((here[1] * Math.PI) / 180);
        const cum = [0];
        for (let i = 1; i < line.length; i++) {
          const a = line[i - 1] ?? here;
          const b = line[i] ?? here;
          cum.push((cum[i - 1] ?? 0) + Math.hypot((b[0] - a[0]) * kx, b[1] - a[1]));
        }
        const total = cum.at(-1) ?? 0;
        for (let i = 1; i < line.length - 1; i++) {
          const k = total > 0 ? (cum[i] ?? 0) / total : 0;
          push(line[i] ?? here, prev.ms + (ms - prev.ms) * k, g, !p.matched);
        }
      }
      push(here, ms, g, prev === null || !p.matched);
      prev = { index: pt.index, ms };
    }
  }
  return {
    track: {
      t: Float64Array.from(t),
      lat: Float64Array.from(lat),
      lon: Float64Array.from(lon),
      speed: Float32Array.from(speed),
      ign: Int8Array.from(ign),
      length: t.length,
      truncated: gps.truncated,
    },
    offRoad: Uint8Array.from(off),
  };
}
