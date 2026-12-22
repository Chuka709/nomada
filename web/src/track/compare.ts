// Хэд хэдэн машины замыг зэрэг харах (M01): сонголт, өнгө, нийтлэг цагийн тооцоо. React-гүй.
import { positionAt, type Track } from './track-api';

/**
 * Машин бүрийн шугамын өнгө. Газрын зургийн дэвсгэр (#f4f1ea) дээр аль ч хос нь хэвийн болон өнгө ялгах чадвар
 * сул нүдэнд ялгарна (хосын ΔE ≥ 13), дэвсгэрээс ≥ 3:1. Өнгө нэмэх, солих бол дахин шалгана.
 */
export const COMPARE_COLORS = ['#058dfa', '#8c2d2d', '#778b20', '#6915b6', '#e440a3'] as const;
export const MAX_COMPARE = COMPARE_COLORS.length;

export interface Pick {
  id: string;
  /** `COMPARE_COLORS`-ийн индекс — өөр машин хасагдахад өөрчлөгдөхгүй. */
  slot: number;
}

/** Машиныг нэмэх/хасах; дүүрсэн бол хэвээр. */
export function togglePick(picks: readonly Pick[], id: string): readonly Pick[] {
  if (picks.some((p) => p.id === id)) return picks.filter((p) => p.id !== id);
  const slot = COMPARE_COLORS.findIndex((_, i) => !picks.some((p) => p.slot === i));
  return slot < 0 ? picks : [...picks, { id, slot }];
}

/** Бүх замыг хамарсан цагийн хүрээ; цэггүй бол null. */
export function timeSpan(tracks: Iterable<Track>): { start: number; end: number } | null {
  let start = Infinity;
  let end = -Infinity;
  for (const tr of tracks) {
    if (tr.length === 0) continue;
    start = Math.min(start, tr.t[0] ?? Infinity);
    end = Math.max(end, tr.t[tr.length - 1] ?? -Infinity);
  }
  return start <= end ? { start, end } : null;
}

/** Энэ хугацаанаас хуучин цэгийн хурдыг «одоогийн» гэж харуулахгүй. */
const STALE_MS = 5 * 60_000;

/** `t` мөчид: эхний мессежээс өмнө байрлал алга; сүүлийн цэг хуучирсан бол байрлалтай, хурдгүй. */
export function headAt(tr: Track, t: number): { lat: number; lon: number; speed: number | null } | null {
  if (tr.length === 0 || t < (tr.t[0] ?? 0)) return null;
  const p = positionAt(tr, t);
  if (!p) return null;
  const v = tr.speed[p.i] ?? Number.NaN;
  const fresh = t - (tr.t[p.i] ?? 0) <= STALE_MS;
  return { lat: p.lat, lon: p.lon, speed: fresh && !Number.isNaN(v) ? v : null };
}
