// Координат → хаяг (M01, `POST /v1/addresses`). Ижил цэгийг дахин асуухгүй, зэрэг асуусныг нэг хүсэлтэд нэгтгэнэ.
import { t } from '@/i18n/t';
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';

export interface LatLon {
  lat: number;
  lon: number;
}
const Address = z.object({ address: z.string().nullable(), geofence: z.string().nullable() });
export type Address = z.infer<typeof Address>;
const Answer = z.object({ data: z.array(Address) });

const MAX_POINTS = 200;
const MAX_CACHED = 5000;
/** Геозон нэмсэн, нэрийг нь сольсон бол энэ хугацаанд шинэчлэгдэнэ. */
const FRESH_MS = 10 * 60_000;

/** 4 орон ≈ 10 м: GPS-ийн хэлбэлзэл бүрд шинэ хүсэлт гарахгүй. */
export const addressKey = (p: LatLon): string => `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`;

/** Хаягийн мөр: өөрийн геозон эхэнд. Хоёулаа мэдэгдэхгүй бол `null`. */
export const addressText = (a: Address | null | undefined): string | null =>
  a?.geofence ? [a.geofence, a.address].filter(Boolean).join(' · ') : (a?.address ?? null);

export function createAddressBook(
  fetchFn: typeof fetch = (...a) => fetch(...a),
  now: () => number = () => Date.now(),
): { find: (points: readonly LatLon[]) => Promise<Map<string, Address>> } {
  const known = new Map<string, { value: Promise<Address>; at: number }>();
  const waiting: { key: string; done: (a: Address) => void; fail: (err: unknown) => void }[] = [];

  const send = async (): Promise<void> => {
    const batch = waiting.splice(0, MAX_POINTS);
    if (waiting.length > 0) void send();
    try {
      const points = batch.map((w) => {
        const [lat, lon] = w.key.split(',').map(Number);
        return { lat: lat ?? 0, lon: lon ?? 0 };
      });
      const { data } = parse(Answer, await call('addresses', json('POST', { points }), fetchFn));
      batch.forEach((w, i) => {
        const a = data[i];
        if (a) w.done(a);
        else w.fail(new Error(t('Хаягийн хариу дутуу')));
      });
    } catch (err) {
      for (const w of batch) w.fail(err);
    }
  };
  const one = (key: string): Promise<Address> => {
    const hit = known.get(key);
    if (hit && now() - hit.at < FRESH_MS) return hit.value;
    const value = new Promise<Address>((done, fail) => {
      if (waiting.length === 0) queueMicrotask(() => void send());
      waiting.push({ key, done, fail });
    });
    // Алдааг санахгүй: дараагийн удаа дахин асууна.
    value.catch(() => known.delete(key));
    if (known.size >= MAX_CACHED) known.clear();
    known.set(key, { value, at: now() });
    return value;
  };
  return {
    find: async (points) => {
      const keys = [...new Set(points.map(addressKey))];
      const found = await Promise.all(keys.map(one));
      return new Map(keys.map((k, i) => [k, found[i] as Address]));
    },
  };
}
