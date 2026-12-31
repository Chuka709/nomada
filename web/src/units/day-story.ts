// «Машины өдөр үгээр»: `/v1/units/{id}/trips`-ийн аялал, зогсолтыг уншихад ойлгомжтой мөр болгоно. Аялал, зогсолтын
// дүрэм серверт (тайлантай ижил): энд зөвхөн үг.
import { localeTag, t } from '@/i18n/t';
import { z } from 'zod';
import type { LatLon } from '@/addresses/addresses-api';
import { call, parse } from '@/geofences/geofence-api';
import { distance, distanceUnit, speedUnit } from '@/ui/units';
import { clock } from '@/ui/when';
import { addDays, dateTime, userZone, zonedMs } from '@/ui/zone';
import { formatHours } from './unit-panel';

const Point = z.object({ lat: z.number(), lon: z.number() });
export const Trip = z.object({
  id: z.string(),
  kind: z.enum(['trip', 'stop']),
  start_at: z.string(),
  end_at: z.string().nullable(),
  open_start: z.boolean(),
  start_position: Point,
  end_position: Point.nullable(),
  duration_s: z.number(),
  distance_km: z.number().nullable(),
  silent_km: z.number().nullable(),
  max_speed_kmh: z.number().nullable(),
  short_stops: z.number().nullable(),
});
export type Trip = z.infer<typeof Trip>;
const Page = z.object({ data: z.array(Trip), next_cursor: z.string().nullable() });

export const today = (now: number, tz = userZone()): string => dateTime(now, tz).slice(0, 10);

/** Нэг өдрийн (хэрэглэгчийн цагийн бүсээр) аялал, зогсолт. */
export async function loadDay(
  unitId: string,
  day: string,
  now = Date.now(),
  fetchFn: typeof fetch = fetch,
): Promise<Trip[]> {
  const tz = userZone();
  const from = zonedMs(day, '00:00:00', tz);
  const to = Math.min(now, zonedMs(addDays(day, 1), '00:00:00', tz));
  if (to <= from) return [];
  const q = new URLSearchParams({
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    limit: '1000',
  });
  return parse(Page, await call(`units/${encodeURIComponent(unitId)}/trips?${q.toString()}`, {}, fetchFn)).data;
}

const kmText = (km: number): string =>
  `${distance(km).toLocaleString(localeTag(), { maximumFractionDigits: 1 })} ${distanceUnit()}`;
const endMs = (x: Trip): number => (x.end_at ? Date.parse(x.end_at) : Date.parse(x.start_at) + x.duration_s * 1000);
const at = (ms: number): string => clock(new Date(ms));

/** Энэ зайнаас ойр дууссан бол гарсан газраа буцаж ирсэн. */
const BACK_M = 200;
function metres(a: LatLon, b: LatLon): number {
  const k = Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(a.lat - b.lat, (a.lon - b.lon) * k) * 111_320;
}

/** Өдрийн товч: 1–4 өгүүлбэр. */
export function daySentences(list: readonly Trip[], isToday: boolean): string[] {
  if (list.length === 0) return [isToday ? t('Өнөөдөр мэдээлэл ирээгүй байна.') : t('Энэ өдөр мэдээлэл ирээгүй.')];
  const trips = list.filter((x) => x.kind === 'trip');
  const [first, last] = [trips[0], trips.at(-1)];
  if (!first || !last) return [isToday ? t('Өнөөдөр яваагүй байна.') : t('Энэ өдөр яваагүй.')];
  const km = trips.reduce((n, x) => n + (x.distance_km ?? 0), 0);
  const drive = formatHours(trips.reduce((n, x) => n + x.duration_s * 1000, 0));
  // Анхны хөдөлгөөнөөс өмнөх, сүүлийнхээс хойшхи зогсолт нь замын зогсолт биш.
  const stops = list.filter((x) => x.kind === 'stop' && x.start_at > first.start_at && x.start_at < last.start_at);
  const out = [
    first.open_start ? t('Өдөр эхлэхэд замд явж байсан.') : t('Анх {0} цагт хөдөлсөн.', at(Date.parse(first.start_at))),
    stops.length > 0
      ? t('{0} удаа зогссон, {1} явсан, замд {2}.', String(stops.length), kmText(km), drive)
      : t('{0} явсан, замд {1}.', kmText(km), drive),
  ];
  if (last.end_at === null)
    out.push(
      isToday ? t('Замд явж байна, сүүлийн мэдээлэл {0}.', at(endMs(last))) : t('Өдөр дуусахад замд явж байсан.'),
    );
  else {
    const back =
      !first.open_start && last.end_position !== null && metres(first.start_position, last.end_position) < BACK_M;
    out.push(
      back ? t('{0} цагт гарсан газраа буцаж ирсэн.', at(endMs(last))) : t('Сүүлд {0} цагт зогссон.', at(endMs(last))),
    );
  }
  return out;
}

export interface Line {
  id: string;
  kind: Trip['kind'];
  time: string;
  /** Зогсолтын газар: нэрийг нь хаягаас. */
  at: LatLon | null;
  /** Аяллын гарчиг: «12.4 км явсан». */
  title: string | null;
  text: string;
}
export function dayLines(list: readonly Trip[], isToday: boolean): Line[] {
  return list.map((x): Line => {
    const long = formatHours(x.duration_s * 1000);
    const base = { id: x.id, kind: x.kind, time: at(Date.parse(x.start_at)) };
    if (x.kind === 'stop') {
      const open = x.end_at === null;
      const text =
        x.open_start && open
          ? isToday
            ? t('Өдрийн эхнээс зогссон, сүүлийн мэдээлэл {0}', at(endMs(x)))
            : t('Өдөржин зогссон')
          : x.open_start
            ? t('{0} цаг хүртэл зогссон', at(endMs(x)))
            : open
              ? isToday
                ? t('{0} зогсож байна, сүүлийн мэдээлэл {1}', long, at(endMs(x)))
                : t('Өдөр дуустал зогссон')
              : t('{0} зогссон', long);
      return { ...base, at: x.start_position, title: null, text };
    }
    return {
      ...base,
      at: null,
      title: t('{0} явсан', kmText(x.distance_km ?? 0)),
      text: [
        long,
        x.max_speed_kmh !== null && t('дээд хурд {0} {1}', String(Math.round(distance(x.max_speed_kmh))), speedUnit()),
        x.short_stops !== null && x.short_stops > 0 && t('{0} богино зогсолт', String(x.short_stops)),
        x.silent_km !== null && x.silent_km >= 0.1 && t('{0} нь мэдээлэлгүй', kmText(x.silent_km)),
      ]
        .filter(Boolean)
        .join(' · '),
    };
  });
}
