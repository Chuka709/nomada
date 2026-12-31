// «Энд хэн байсан бэ» (M01, `POST /v1/presence`): байршил URL-д орохгүй.
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';

export const RADII = [50, 100, 200, 500, 1000, 3000] as const;

const Visit = z.object({
  unit_id: z.string(),
  arrived_at: z.string().nullable(),
  last_seen_at: z.string(),
  passing: z.boolean(),
  closest_m: z.number(),
});
export type Visit = z.infer<typeof Visit>;
const Answer = z.object({ data: z.array(Visit), truncated: z.boolean() });
export type Answer = z.infer<typeof Answer>;

export interface Question {
  lat: number;
  lon: number;
  radius: number;
  from: Date;
  to: Date;
}

export const findPresence = async (q: Question, fetchFn: typeof fetch = fetch): Promise<Answer> =>
  parse(
    Answer,
    await call(
      'presence',
      json('POST', { lat: q.lat, lon: q.lon, radius_m: q.radius, from: q.from.toISOString(), to: q.to.toISOString() }),
      fetchFn,
      // 31 хоногийн түүх олон машинд удаан уншигдана.
      40_000,
    ),
  );

/** Машинаар нь бүлэглэнэ; дараалал нь эхэлж гарсан цагаар. */
export function byUnit(visits: readonly Visit[]): [unitId: string, visits: Visit[]][] {
  const out = new Map<string, Visit[]>();
  for (const v of visits) {
    const list = out.get(v.unit_id);
    if (list) list.push(v);
    else out.set(v.unit_id, [v]);
  }
  return [...out];
}
