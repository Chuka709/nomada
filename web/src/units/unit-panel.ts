// Машины самбарын тооцоо (React-гүй, тестлэгдэхүйц): өнөөдрийн зам, сүүлийн мэдрэгчийн утгууд.
import { t } from '@/i18n/t';
import type { Message } from '@/messages/messages-api';
import { sensorLabel, sensorValue } from '@/track/sensor-series';
import { findStops, type Track, trackStats } from '@/track/track-api';

export interface DaySummary {
  km: number;
  /** Нийт хугацаанаас зогсолтуудыг хассан. */
  drivingMs: number;
}
export function daySummary(tr: Track): DaySummary {
  const { distanceKm, durationMs } = trackStats(tr);
  const stopped = findStops(tr).reduce((n, s) => n + s.end - s.start, 0);
  return { km: distanceKm, drivingMs: Math.max(0, durationMs - stopped) };
}

/** Ижил зүйлийг хэмжих мэдрэгч тохируулсан бол түүхий параметрийг давхар харуулахгүй. */
const SAME: Record<string, string> = {
  pwr_ext: 'voltage',
  power: 'voltage',
  pwr_int: 'battery',
  battery: 'battery',
};
/**
 * Диспетчерт хэрэгтэй, бүх протоколд ижил утгатай параметрүүд: `power`, `battery` шууд холбогдсон төхөөрөмжийнх, `pwr_*`, `gsm`
 * Wialon-ых. `rssi`-ийн хуваарь протокол бүрд өөр тул хувиар нь «Сүлжээ» мөрөнд. Бусад нь «Мессеж» хуудсанд.
 */
const SHOWN = ['pwr_ext', 'power', 'pwr_int', 'battery', 'gsm', 'sat'];
export function sensorRows(
  params: Message['params'],
  kinds: readonly string[] = [],
): { name: string; label: string; value: string }[] {
  return SHOWN.flatMap((name) => {
    const v = params[name];
    return typeof v === 'number' && !kinds.includes(SAME[name] ?? '')
      ? [{ name, label: sensorLabel(name), value: sensorValue(name, v) }]
      : [];
  });
}

/** «45 мин», «3 ц 05 мин». */
export function formatHours(ms: number): string {
  const m = Math.round(ms / 60_000);
  return m < 60
    ? t('{0} мин', String(m))
    : t('{0} ц {1} мин', String(Math.floor(m / 60)), String(m % 60).padStart(2, '0'));
}
