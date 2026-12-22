// Трекийг зам дээр тааруулах (ADR-0018). Хөдөлгүүрийн хариунд сохроор итгэхгүй: замаас хол, тасарсан, хэт тойрсон
// хэсгийг GPS-ээр нь үлдээнэ — замгүй газар худал зам зурахгүй.
import type { GpsPoint, MatchResult } from '../routing/map-matcher';
import type { LonLat } from '../routing/polyline';

/** Мэдээлэлгүй ийм завсрыг таамгаар нөхөхгүй. */
const GAP_MS = 5 * 60_000;
const GAP_M = 5_000;
/** Зогсож байх үеийн GPS-ийн хэлбэлзэл: ийм ойр, удаан цэгийг хөдөлгөөн гэж үзэхгүй. */
const STILL_KMH = 3;
const STILL_M = 50;
/** Тааруулсан цэг GPS-ээс үүнээс хол бол зам дээр яваагүй. */
const MAX_OFFSET_M = 30;
/** Хоёр цэгийн хоорондох зам шулуунаасаа ийм их урт бол буруу тойруулга. */
const MAX_DETOUR = 3;
const DETOUR_SLACK_M = 200;
const MAX_SPEED_MS = 60;
/** Замтай санамсаргүй огтлолцсон ганц нэг цэгийг тааруулсанд тооцохгүй. */
const MIN_RUN = 3;

export interface TrackRow extends GpsPoint {
  spd: number | null;
}

export interface Piece {
  /** true — зам дээр; false — GPS-ийн цэгүүдийг шулуунаар холбосон. */
  matched: boolean;
  coordinates: LonLat[];
  /** GPS цэгийн цаг (Unix мс) ба түүний `coordinates` дахь индекс (буурахгүй). */
  points: { t: number; index: number }[];
}

const RAD = Math.PI / 180;
export function distanceM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const h =
    Math.sin(((b.lat - a.lat) * RAD) / 2) ** 2 +
    Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(((b.lon - a.lon) * RAD) / 2) ** 2;
  return 12_742_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}
const at = (c: LonLat): { lat: number; lon: number } => ({ lat: c[1], lon: c[0] });

interface Moving {
  row: TrackRow;
  /** Энэ байрлалд зогсож байсан дараагийн цэгүүдийн цаг. */
  still: number[];
}

/** Зогсолтын цэгүүдийг нэгтгэж, урт завсраар таслана. */
export function splitTrack(rows: readonly TrackRow[]): Moving[][] {
  const chunks: Moving[][] = [];
  let chunk: Moving[] = [];
  let prev: TrackRow | undefined;
  for (const row of rows) {
    const last = chunk.at(-1);
    if (last && row.spd !== null && row.spd < STILL_KMH && distanceM(last.row, row) < STILL_M) {
      last.still.push(row.t);
    } else {
      if (prev && (row.t - prev.t > GAP_MS || distanceM(prev, row) > GAP_M)) {
        chunks.push(chunk);
        chunk = [];
      }
      chunk.push({ row, still: [] });
    }
    prev = row;
  }
  if (chunk.length > 0) chunks.push(chunk);
  return chunks;
}

interface OnShape {
  /** `shape[seg]` → `shape[seg + 1]` хэрчим дээрх `k` (0–1) байрлал. */
  seg: number;
  k: number;
  at: LonLat;
}

/** Цэгийн `shape` дээрх байрлал: өөрийн замын хэсэг дотор, өмнөх цэгээс хойш (буцаж явахгүй). */
function locate(r: MatchResult, p: { lat: number; lon: number; edge: number }, from: OnShape | null): OnShape | null {
  const edge = r.edges[p.edge];
  if (!edge) return null;
  const kx = Math.cos(p.lat * RAD);
  let best: OnShape | null = null;
  let bestD = Infinity;
  for (let seg = Math.max(edge.begin, from?.seg ?? 0); seg < edge.end; seg++) {
    const a = r.shape[seg];
    const b = r.shape[seg + 1];
    if (!a || !b) break;
    const dx = (b[0] - a[0]) * kx;
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    let k = len2 === 0 ? 0 : ((p.lon - a[0]) * kx * dx + (p.lat - a[1]) * dy) / len2;
    k = Math.min(1, Math.max(from?.seg === seg ? from.k : 0, k));
    const here: LonLat = [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
    const d = ((p.lon - here[0]) * kx) ** 2 + (p.lat - here[1]) ** 2;
    if (d < bestD) {
      bestD = d;
      best = { seg, k, at: here };
    }
  }
  return best;
}

/** Хоёр байрлалын хоорондох оройнууд (хоёр төгсгөлгүй). */
const between = (shape: readonly LonLat[], a: OnShape, b: OnShape): LonLat[] => shape.slice(a.seg + 1, b.seg + 1);

function lengthM(line: readonly LonLat[]): number {
  let d = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1];
    const b = line[i];
    if (a && b) d += distanceM(at(a), at(b));
  }
  return d;
}

/** Нэг хэсгийн GPS цэг ба хөдөлгүүрийн хариу → зам дээрх ба GPS-ийн хэрчмүүд, цагийн дарааллаар. */
export function buildPieces(chunk: readonly Moving[], result: MatchResult | null): Piece[] {
  const spots: (OnShape | null)[] = [];
  let last: OnShape | null = null;
  chunk.forEach((_, i) => {
    const m = result?.points[i];
    const spot = result && m && m.offsetM <= MAX_OFFSET_M ? locate(result, m, last) : null;
    spots.push(spot);
    if (spot) last = spot;
  });
  // legs[i]: i → i+1 хоорондох зам; null бол GPS-ээр.
  const legs: (LonLat[] | null)[] = chunk.slice(1).map((next, i) => {
    const prev = chunk[i];
    const a = spots[i];
    const b = spots[i + 1];
    if (!result || !prev || !a || !b) return null;
    if (result.points[i]?.breaksAfter || result.points[i + 1]?.breaksBefore) return null;
    const mid = between(result.shape, a, b);
    const road = lengthM([a.at, ...mid, b.at]);
    const seconds = (next.row.t - prev.row.t) / 1000;
    const straight = distanceM(prev.row, next.row);
    return road <= straight * MAX_DETOUR + DETOUR_SLACK_M && road <= seconds * MAX_SPEED_MS + DETOUR_SLACK_M ? mid : null;
  });
  // Хэт богино тааруулалтыг хасна.
  for (let i = 0; i < legs.length; ) {
    let j = i;
    while (j < legs.length && (legs[j] !== null) === (legs[i] !== null)) j++;
    if (legs[i] !== null && j - i < MIN_RUN - 1) legs.fill(null, i, j);
    i = j;
  }

  const pieces: Piece[] = [];
  const stamp = (piece: Piece, m: Moving, withStill: boolean): void => {
    const index = piece.coordinates.length - 1;
    piece.points.push({ t: m.row.t, index });
    if (withStill) for (const t of m.still) piece.points.push({ t, index });
  };
  const place = (i: number, matched: boolean): LonLat => {
    const row = chunk[i]?.row;
    return (matched ? spots[i]?.at : undefined) ?? [row?.lon ?? 0, row?.lat ?? 0];
  };
  let piece: Piece | null = null;
  legs.forEach((leg, i) => {
    const matched = leg !== null;
    const [a, b] = [chunk[i], chunk[i + 1]];
    if (!a || !b) return;
    if (piece?.matched !== matched) {
      piece = { matched, coordinates: [place(i, matched)], points: [] };
      pieces.push(piece);
      // Зогсолтын цагийг нэг л хэрчимд (дараагийнх нь эхэнд) тооцно: өмнөх хэрчим ирсэн мөчөөр дуусна.
      stamp(piece, a, true);
    }
    piece.coordinates.push(...(leg ?? []), place(i + 1, matched));
    const nextLeg = legs[i + 1];
    stamp(piece, b, nextLeg === undefined || (nextLeg !== null) === matched);
  });
  const only = chunk[0];
  if (pieces.length === 0 && only) {
    const p: Piece = { matched: false, coordinates: [[only.row.lon, only.row.lat]], points: [] };
    stamp(p, only, true);
    pieces.push(p);
  }
  return pieces;
}

/** Хуудасны бүх цэг → хэрчмүүд. `match` — нэг хэсгийг хөдөлгүүрт өгнө. */
export async function matchTrack(
  rows: readonly TrackRow[],
  match: (points: readonly GpsPoint[]) => Promise<MatchResult | null>,
  concurrency = 2,
): Promise<Piece[]> {
  const chunks = splitTrack(rows);
  const out: Piece[][] = chunks.map(() => []);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let i = next++; i < chunks.length; i = next++) {
      const chunk = chunks[i] ?? [];
      const result = chunk.length >= MIN_RUN ? await match(chunk.map((m) => m.row)) : null;
      out[i] = buildPieces(chunk, result);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return out.flat();
}
