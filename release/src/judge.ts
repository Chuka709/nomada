// Шинэ хувилбарыг буцаах эсэх: зөвхөн тоогоор, цаг, файлгүй цэвэр функц.
import type { Ring, Sample } from './log.ts';

export const WINDOW_MS = 5 * 60_000;
/** Ганц нэг санамсаргүй алдаанаас болж буцаахгүй. */
const MIN_ERRORS = 5;
const ERROR_RATIO = 0.02;
const MIN_FOR_LATENCY = 50;
const SLOW_S = 1;
/** Харьцуулах хүсэлт хүрэлцэхгүй үед (бүгд шинэ хувилбарт шилжсэн). */
const SLOW_ALONE_S = 3;

export interface Stats {
  total: number;
  errors: number;
  p95: number | null;
  timed: number;
}

export function stats(samples: readonly Sample[], ring: Ring, from: number): Stats {
  const mine = samples.filter((s) => s.ring === ring && s.at >= from);
  const times = mine.flatMap((s) => (s.seconds === null ? [] : [s.seconds])).sort((a, b) => a - b);
  return {
    total: mine.length,
    errors: mine.filter((s) => s.bad).length,
    p95: times[Math.ceil(times.length * 0.95) - 1] ?? null,
    timed: times.length,
  };
}

const ratio = (s: Stats): number => (s.total === 0 ? 0 : s.errors / s.total);
const percent = (n: number): string => `${(n * 100).toFixed(1)}%`;

/** Буцаах шалтгаан; хэвийн бол `null`. Хоёр хувилбар зэрэг муудвал (сан унасан) шинэ хувилбарын буруу биш. */
export function verdict(canary: Stats, stable: Stats): string | null {
  const bad = ratio(canary);
  if (canary.errors >= MIN_ERRORS && bad > Math.max(ERROR_RATIO, 3 * ratio(stable))) {
    return `алдаа ${percent(bad)} (${canary.errors}/${canary.total}), одоогийн хувилбарт ${percent(ratio(stable))}`;
  }
  if (canary.p95 !== null && canary.timed >= MIN_FOR_LATENCY) {
    const comparable = stable.p95 !== null && stable.timed >= MIN_FOR_LATENCY;
    const limit = comparable ? Math.max(SLOW_S, 2 * (stable.p95 ?? 0)) : SLOW_ALONE_S;
    if (canary.p95 > limit) return `удаан: p95 ${canary.p95.toFixed(2)} с, зөвшөөрөх дээд ${limit.toFixed(2)} с`;
  }
  return null;
}
