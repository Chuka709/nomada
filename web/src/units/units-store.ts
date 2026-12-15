// Машинуудын төлөв — React-аас гадуурх store (docs/14: газрын зургийн төлөв React state биш). Газрын зураг
// `subscribe`-аар сонсож, `GeoJSONSource.setData`-аар шинэчилнэ. Centrifugo-гийн шинэчлэл ч энд `upsert` хийнэ.
import type { Feature, FeatureCollection, Point } from 'geojson';
import { createStore } from 'zustand/vanilla';
import { statusOf, type UnitState, type UnitStatus } from './unit-state';

export interface UnitProps {
  id: string;
  status: UnitStatus;
  speed: number;
  course: number;
  time: string;
}

interface UnitsState {
  units: ReadonlyMap<string, UnitState>;
  /** Бүхэлд нь солино (эхний ачаалал). */
  replaceAll: (list: readonly UnitState[]) => void;
  /** Нэг буюу хэд хэдэн машиныг шинэчилнэ (бодит цагийн шинэчлэл). */
  upsert: (list: readonly UnitState[]) => void;
}

export const createUnitsStore = () =>
  createStore<UnitsState>()((set) => ({
    units: new Map(),
    replaceAll: (list) => {
      set({ units: new Map(list.map((u) => [u.unit_id, u])) });
    },
    upsert: (list) => {
      if (list.length === 0) return;
      set((s) => {
        const next = new Map(s.units);
        for (const u of list) next.set(u.unit_id, u);
        return { units: next };
      });
    },
  }));

export type UnitsStore = ReturnType<typeof createUnitsStore>;

/** Байршилтай машинууд → MapLibre-ийн GeoJSON. Байршилгүй (`never_connected`) машин газрын зурагт гарахгүй. */
export function toFeatureCollection(units: ReadonlyMap<string, UnitState>): FeatureCollection<Point, UnitProps> {
  const features: Feature<Point, UnitProps>[] = [];
  for (const u of units.values()) {
    if (!u.position) continue;
    features.push({
      type: 'Feature',
      id: u.unit_id,
      geometry: { type: 'Point', coordinates: [u.position.lon, u.position.lat] },
      properties: {
        id: u.unit_id,
        status: statusOf(u),
        speed: Math.round(u.position.speed_kmh ?? 0),
        course: u.position.course_deg ?? 0,
        time: u.device_time ?? '',
      },
    });
  }
  return { type: 'FeatureCollection', features };
}
