// Машинуудын төлөв — React-аас гадуурх store (docs/14: газрын зургийн төлөв React state биш). Газрын зураг
// `subscribe`-аар сонсож, `GeoJSONSource.setData`-аар шинэчилнэ. Centrifugo-гийн шинэчлэл ч энд `upsert` хийнэ.
import type { Feature, FeatureCollection, Point } from 'geojson';
import { createStore } from 'zustand/vanilla';
import { unitColor } from '@/ui/unit-visuals';
import { iconImageId } from './icon-image';
import { iconOf, type UnitInfo } from './unit-info';
import { lastSeenMs, ONLINE_WINDOW_MS, statusOf, type UnitState, type UnitStatus } from './unit-state';

export interface UnitProps {
  id: string;
  /** Нэр (бүртгэл ачаалагдаагүй бол хоосон). */
  name: string;
  plate: string;
  status: UnitStatus;
  speed: number;
  course: number;
  time: string;
  /** Машины өнгө (дугуй) ба icon-ы бэх — «Төрөл» харагдац. */
  color: string;
  img: string;
}

interface UnitsState {
  units: ReadonlyMap<string, UnitState>;
  /** Бүртгэлийн мэдээлэл (нэр, icon, өнгө) — төлөвөөс тусдаа, ховор өөрчлөгдөнө. */
  info: ReadonlyMap<string, UnitInfo>;
  /** Бүртгэл ачаалагдсан: `info` хоосон бол машин үнэхээр алга. */
  infoReady: boolean;
  setInfo: (list: readonly UnitInfo[]) => void;
  /** Бүхэлд нь солино (эхний ачаалал). */
  replaceAll: (list: readonly UnitState[]) => void;
  /**
   * Нэг буюу хэд хэдэн машиныг шинэчилнэ (бодит цагийн шинэчлэл). Одоогийнхоос хуучин `device_time`-тай
   * цэгийг үл тооно (Centrifugo at-least-once — давтагдсан/хоцорсон мессеж). Юу ч өөрчлөгдөөгүй бол мэдэгдэхгүй.
   */
  upsert: (list: readonly UnitState[]) => void;
  /**
   * Сүүлийн мессежээс хойш `ONLINE_WINDOW_MS`-ээс удсан `online` машиныг `offline` болгоно (API-тай ижил дүрэм —
   * хуудсыг дахин ачаалахгүйгээр). Юу ч өөрчлөгдөөгүй бол мэдэгдэхгүй.
   */
  expire: (nowMs: number) => void;
}

const timeOf = (u: UnitState): number => (u.device_time ? Date.parse(u.device_time) : 0);

export const createUnitsStore = () =>
  createStore<UnitsState>()((set, get) => ({
    units: new Map(),
    info: new Map(),
    infoReady: false,
    setInfo: (list) => {
      set({ info: new Map(list.map((u) => [u.id, u])), infoReady: true });
    },
    replaceAll: (list) => {
      set({ units: new Map(list.map((u) => [u.unit_id, u])) });
    },
    upsert: (list) => {
      const cur = get().units;
      let next: Map<string, UnitState> | null = null;
      for (const u of list) {
        const prev = (next ?? cur).get(u.unit_id);
        if (!prev?.position || timeOf(u) >= timeOf(prev)) {
          next ??= new Map(cur);
          next.set(u.unit_id, u);
          continue;
        }
        // Хуучин цэг (давтагдсан эсвэл төхөөрөмжийн цаг хойшилсон): байршлыг солихгүй, гэхдээ шинэ мессеж бол
        // «сүүлийн мессеж»-ийг шинэчилнэ — эс тэгвээс идэвхтэй машин expire-аар offline болно.
        const seen = lastSeenMs(u);
        const prevSeen = lastSeenMs(prev);
        if (seen === null || (prevSeen !== null && seen <= prevSeen)) continue;
        next ??= new Map(cur);
        next.set(u.unit_id, {
          ...prev,
          connection: { status: 'online', last_message_at: u.connection.last_message_at ?? null },
        });
      }
      if (next) set({ units: next });
    },
    expire: (nowMs) => {
      const cur = get().units;
      let next: Map<string, UnitState> | null = null;
      for (const u of cur.values()) {
        if (u.connection.status !== 'online') continue;
        const seen = lastSeenMs(u);
        if (seen === null || nowMs - seen <= ONLINE_WINDOW_MS) continue;
        next ??= new Map(cur);
        next.set(u.unit_id, { ...u, moving: false, connection: { ...u.connection, status: 'offline' } });
      }
      if (next) set({ units: next });
    },
  }));

export type UnitsStore = ReturnType<typeof createUnitsStore>;

/** Идэвхтэй машины тоо ба түүнээс газрын зурагт байгаа нь. */
export function countUnits(
  units: ReadonlyMap<string, UnitState>,
  info: ReadonlyMap<string, UnitInfo>,
): { total: number; placed: number } {
  let total = 0;
  let placed = 0;
  for (const u of units.values()) {
    if (info.get(u.unit_id)?.active === false) continue;
    total += 1;
    if (u.position) placed += 1;
  }
  return { total, placed };
}

/** Байршилтай машинууд → MapLibre-ийн GeoJSON. Байршилгүй (`never_connected`) машин газрын зурагт гарахгүй,
 *  идэвхгүй болгосон (архивласан) машин ч мөн — жагсаалттай ижил. */
export function toFeatureCollection(
  units: ReadonlyMap<string, UnitState>,
  info: ReadonlyMap<string, UnitInfo> = new Map(),
): FeatureCollection<Point, UnitProps> {
  const features: Feature<Point, UnitProps>[] = [];
  for (const u of units.values()) {
    if (!u.position) continue;
    const i = info.get(u.unit_id);
    if (i?.active === false) continue;
    const c = unitColor(i?.color);
    features.push({
      type: 'Feature',
      id: u.unit_id,
      geometry: { type: 'Point', coordinates: [u.position.lon, u.position.lat] },
      properties: {
        id: u.unit_id,
        name: i?.name ?? '',
        plate: i?.plate_number ?? '',
        status: statusOf(u),
        speed: Math.round(u.position.speed_kmh ?? 0),
        course: u.position.course_deg ?? 0,
        time: u.device_time ?? '',
        color: c.hex,
        img: iconImageId(iconOf(i), c.ink),
      },
    });
  }
  return { type: 'FeatureCollection', features };
}
