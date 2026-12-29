// Хэд хэдэн машиныг зэрэг харах (M01): сонголт, жижиг store, машины араас үлдэх ул мөр. React-гүй.
import type { Track } from '@/track/track-api';
import type { UnitsStore } from '@/units/units-store';

/** Цонх бүр тусдаа WebGL зурагтай; Android-ын Chrome 8-аас олныг зэрэг барихгүй. */
export const MAX_MULTI = 8;

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** `?units=a,b` эсвэл хөтөчид хадгалсан мөр → машины ID (давхардалгүй, MAX_MULTI хүртэл). */
export function parseIds(raw: string | null | undefined): string[] {
  const ids = (raw ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => ID.test(s));
  return [...new Set(ids)].slice(0, MAX_MULTI);
}

export function toggleId(ids: readonly string[], id: string): readonly string[] {
  if (ids.includes(id)) return ids.filter((x) => x !== id);
  return ids.length < MAX_MULTI ? [...ids, id] : ids;
}

/** Бүх машины store-оос зөвхөн сонгосныг `to` руу хуулж, өөрчлөгдөх бүрд шинэчилнэ. Цонхнууд 20k машиныг дахин зурахгүй. */
export function mirrorPicked(from: UnitsStore, to: UnitsStore, ids: readonly string[]): () => void {
  const sync = (): void => {
    const src = from.getState();
    const dst = to.getState();
    const pick = <T>(m: ReadonlyMap<string, T>): T[] =>
      ids.flatMap((id) => {
        const v = m.get(id);
        return v === undefined ? [] : [v];
      });
    const same = <T>(list: readonly T[], m: ReadonlyMap<string, T>, id: (v: T) => string): boolean =>
      list.length === m.size && list.every((v) => m.get(id(v)) === v);
    const units = pick(src.units);
    const info = pick(src.info);
    if (!same(units, dst.units, (u) => u.unit_id)) dst.replaceAll(units);
    if (!same(info, dst.info, (i) => i.id)) dst.setInfo(info);
  };
  sync();
  return from.subscribe(sync);
}

/** Ул мөрийн урт. */
export const TRAIL_MS = 30 * 60_000;
/** Үүнээс удаан тасарсан хоёр цэгийг шулуунаар холбохгүй. */
const GAP_MS = 5 * 60_000;

/** Сүүлийн цэгээс буцаад 30 минутын зам. */
export class Trail {
  #points: { t: number; at: [number, number] }[] = [];

  /** Түүхийг ачаална; энэ хооронд ирсэн шинэ цэгүүд хэвээр. */
  load(tr: Track): void {
    const old = Array.from(tr.t, (t, i) => ({ t, at: [tr.lon[i] ?? 0, tr.lat[i] ?? 0] as [number, number] }));
    const end = old.at(-1)?.t ?? -Infinity;
    this.#points = [...old, ...this.#points.filter((p) => p.t > end)];
    this.#trim();
  }
  add(t: number, lon: number, lat: number): void {
    if (t <= (this.#points.at(-1)?.t ?? -Infinity)) return;
    this.#points.push({ t, at: [lon, lat] });
    this.#trim();
  }
  lines(): [number, number][][] {
    const out: [number, number][][] = [];
    let prev = -Infinity;
    for (const p of this.#points) {
      if (p.t - prev > GAP_MS) out.push([]);
      out.at(-1)?.push(p.at);
      prev = p.t;
    }
    return out.filter((l) => l.length > 1);
  }
  #trim(): void {
    const from = (this.#points.at(-1)?.t ?? 0) - TRAIL_MS;
    this.#points = this.#points.filter((p) => p.t >= from);
  }
}
