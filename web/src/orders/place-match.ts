// Бичсэн хаягийг бүртгэлтэй цэгтэй тааруулах. Зөвхөн яг таарвал: ойролцоо нэрээр таамаглавал ачаа буруу газар очно.
import type { Place } from '@/places/places-api';

const key = (s: string): string => s.trim().replace(/\s+/g, ' ').toLowerCase();
export interface PlaceIndex {
  /** Сонгох жагсаалтын утга ↔ цэг; ижил нэртэй цэгүүд хаягаараа ялгарна. */
  options: { label: string; place: Place }[];
  labelOf: (id: string) => string | null;
  find: (text: string) => Place | null;
}
export function indexPlaces(places: readonly Place[]): PlaceIndex {
  const names = new Map<string, number>();
  for (const p of places) names.set(key(p.name), (names.get(key(p.name)) ?? 0) + 1);
  const options = places.map((place) => {
    const alone = names.get(key(place.name)) === 1;
    const hint =
      place.address ?? place.external_id ?? `${place.location.lat.toFixed(5)}, ${place.location.lon.toFixed(5)}`;
    return { label: alone ? place.name : `${place.name} (${hint})`, place };
  });
  // Хоёр цэгт таарах бичвэр аль нь болох нь тодорхойгүй тул `null`.
  const by = new Map<string, Place | null>();
  const add = (text: string | null | undefined, p: Place): void => {
    if (!text) return;
    const known = by.get(key(text));
    by.set(key(text), known === undefined || known?.id === p.id ? p : null);
  };
  for (const { label, place } of options) {
    add(label, place);
    add(place.name, place);
    add(place.external_id, place);
    add(place.address, place);
  }
  const labels = new Map(options.map((o) => [o.place.id, o.label]));
  return { options, labelOf: (id) => labels.get(id) ?? null, find: (text) => by.get(key(text)) ?? null };
}
