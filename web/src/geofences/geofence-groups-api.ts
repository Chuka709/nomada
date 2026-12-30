// Геозоны бүлэг (M01, `/v1/geofence-groups`). Гишүүнчлэл нь `Geofence.groups`-д ирдэг тул тоог жагсаалтаас тооцно.
import { localeTag } from '@/i18n/t';
import { z } from 'zod';
import { call, type Geofence, json, parse } from './geofence-api';

const GeofenceGroup = z.object({ id: z.string(), name: z.string() });
export type GeofenceGroup = z.infer<typeof GeofenceGroup>;
/** Нэг хүсэлтэд өөрчлөх геозон (API-ийн хязгаар; proxy-ийн 256 KB-д багтана). */
const MAX_CHANGES = 5000;

const collator = new Intl.Collator(localeTag(), { sensitivity: 'base', numeric: true });

export async function listGeofenceGroups(fetchFn: typeof fetch = fetch): Promise<GeofenceGroup[]> {
  const r = parse(z.object({ data: z.array(GeofenceGroup) }), await call('geofence-groups', {}, fetchFn));
  return r.data.sort((a, b) => collator.compare(a.name, b.name));
}

export interface GroupChange {
  name: string;
  add: string[];
  remove: string[];
}
/** `id === null` — шинэ бүлэг. Олон геозоныг хэсэгчлэн илгээнэ; дахин илгээхэд хор болохгүй (add/remove идемпотент). */
export async function saveGeofenceGroup(
  id: string | null,
  change: GroupChange,
  fetchFn: typeof fetch = fetch,
): Promise<GeofenceGroup> {
  const first = change.add.slice(0, MAX_CHANGES);
  const path = (g: string): string => `geofence-groups/${encodeURIComponent(g)}`;
  let group = parse(
    GeofenceGroup,
    id === null
      ? await call('geofence-groups', json('POST', { name: change.name, geofence_ids: first }), fetchFn)
      : await call(path(id), json('PATCH', { name: change.name, add: first }), fetchFn),
  );
  const send = async (field: 'add' | 'remove', ids: string[]): Promise<void> => {
    for (let i = 0; i < ids.length; i += MAX_CHANGES) {
      const part = json('PATCH', { [field]: ids.slice(i, i + MAX_CHANGES) });
      group = parse(GeofenceGroup, await call(path(group.id), part, fetchFn));
    }
  };
  try {
    await send('add', change.add.slice(MAX_CHANGES));
    await send('remove', change.remove);
  } catch (err) {
    // Хагас үүссэн бүлэг үлдвэл дахин хадгалахад нэр нь давхардана.
    if (id === null) await deleteGeofenceGroup(group.id, fetchFn).catch(() => undefined);
    throw err;
  }
  return group;
}

export async function deleteGeofenceGroup(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(`geofence-groups/${encodeURIComponent(id)}`, { method: 'DELETE' }, fetchFn);
}

/** Шүүлтүүрийн утга: бүгд, бүлэггүй эсвэл бүлгийн id. */
export const ALL = 'all';
export const NONE = 'none';

/** Устсан бүлгийн (хуучин хадгалсан) сонголт «бүгд» болно. */
export const validFilter = (filter: string, groups: readonly GeofenceGroup[]): string =>
  filter === NONE || groups.some((g) => g.id === filter) ? filter : ALL;

export const inGroup = (groups: Geofence['groups'], filter: string): boolean =>
  filter === ALL || (filter === NONE ? !groups?.length : (groups?.includes(filter) ?? false));

/** Бүлэг бүрийн геозоны тоо; `NONE` — бүлэггүй. */
export function groupCounts(list: readonly Pick<Geofence, 'groups'>[]): Map<string, number> {
  const n = new Map<string, number>();
  for (const g of list) {
    for (const id of g.groups?.length ? g.groups : [NONE]) n.set(id, (n.get(id) ?? 0) + 1);
  }
  return n;
}
