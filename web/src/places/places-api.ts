// Цэг (M01 POI, `/v1/places`): харилцагч, агуулах зэрэг байршил. Эрх, алдаа — геозонтой ижил.
import { localeTag } from '@/i18n/t';
import { z } from 'zod';
import { call, type Geofence, json, parse } from '@/geofences/geofence-api';

export const Place = z.object({
  id: z.string(),
  external_id: z.string().nullable().optional(),
  name: z.string(),
  location: z.object({ lat: z.number(), lon: z.number() }),
  radius_m: z.number(),
  address: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  color: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  custom_fields: z.record(z.string(), z.unknown()).optional(),
});
export type Place = z.infer<typeof Place>;

export const DEFAULT_PLACE_COLOR = '#e8590c';
export const DEFAULT_PLACE_RADIUS = 100;

const Page = z.object({ data: z.array(Place), next_cursor: z.string().nullable() });

/** Бүх цэг (байгууллагад ≤ 10 000), хуудсаар. */
export async function listPlaces(fetchFn: typeof fetch = fetch): Promise<Place[]> {
  const out: Place[] = [];
  let after: string | null = null;
  for (let i = 0; i < 11; i += 1) {
    const q: string = after ? `&after=${encodeURIComponent(after)}` : '';
    const page = parse(Page, await call(`places?limit=1000${q}`, {}, fetchFn));
    out.push(...page.data);
    after = page.next_cursor;
    if (!after) break;
  }
  return out;
}

export interface PlaceInput {
  name: string;
  location: { lat: number; lon: number };
  radius_m: number;
  external_id: string | null;
  address: string | null;
  phone: string | null;
  color: string | null;
  description: string | null;
  /** Засахад зөвхөн өөрчлөгдсөн түлхүүр; `null` — арилгана. */
  custom_fields?: Record<string, unknown>;
}

export async function createPlace(p: PlaceInput, fetchFn: typeof fetch = fetch): Promise<Place> {
  return parse(Place, await call('places', json('POST', p), fetchFn));
}
export async function createPlaces(items: PlaceInput[], fetchFn: typeof fetch = fetch): Promise<Place[]> {
  return parse(z.object({ data: z.array(Place) }), await call('places/batch', json('POST', { items }), fetchFn)).data;
}
export async function updatePlace(
  id: string,
  patch: Partial<PlaceInput>,
  fetchFn: typeof fetch = fetch,
): Promise<Place> {
  return parse(Place, await call(`places/${encodeURIComponent(id)}`, json('PATCH', patch), fetchFn));
}
export async function deletePlace(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(`places/${encodeURIComponent(id)}`, { method: 'DELETE' }, fetchFn);
}

const overlays = new WeakMap<Place, Geofence>();
/** Газрын зурагт радиустай тойргоор зурна (геозоны давхарга). Ижил цэгт ижил объект — хүрээг дахин тооцохгүй. */
export function toOverlay(p: Place): Geofence {
  const known = overlays.get(p);
  if (known) return known;
  const g: Geofence = {
    id: p.id,
    name: p.name,
    kind: 'circle',
    geometry: { type: 'Point', coordinates: [p.location.lon, p.location.lat] },
    radius_m: p.radius_m,
    color: p.color ?? DEFAULT_PLACE_COLOR,
  };
  overlays.set(p, g);
  return g;
}

const collator = new Intl.Collator(localeTag(), { sensitivity: 'base', numeric: true });
/** Нэр, код, хаяг, утсаар хайж нэрээр эрэмбэлнэ. */
export function matchPlaces(list: readonly Place[], q: string): Place[] {
  const needle = q.trim().toLowerCase();
  return list
    .filter(
      (p) =>
        needle === '' ||
        [p.name, p.external_id, p.address, p.phone].some((v) => v?.toLowerCase().includes(needle) === true),
    )
    .sort((a, b) => collator.compare(a.name, b.name) || (a.id < b.id ? -1 : 1));
}

/** Монголын 8 оронтой дугаарыг ижил хэлбэрт: «99112233», «9911 2233» → «9911-2233»; бусдыг бичсэнээр нь. */
const phoneLabel = (p: string): string => p.replace(/^(\d{4})[\s-]?(\d{4})$/, '$1-$2');

/** «7700-0000, 9911-2233» → дугаар бүр тусдаа залгах холбоостой. */
export const phoneNumbers = (text: string): { label: string; href: string }[] =>
  text
    .split(/[,;/]/)
    .map((p) => p.trim())
    .filter((p) => /\d/.test(p))
    .map((p) => ({ label: phoneLabel(p), href: `tel:${p.replace(/[^\d+]/g, '')}` }));

/** «47.9184, 106.9177» (Google Maps-ийн хуулдаг дараалал) → байршил; буруу бол `null`. */
export function parseCoordinates(text: string): { lat: number; lon: number } | null {
  const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(text);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}
export const formatCoordinates = (p: { lat: number; lon: number }): string =>
  `${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}`;
