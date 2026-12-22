'use client';
// Мониторингийн газрын зурагт геозон, цэгүүдийг харуулах/нуух товч. Асаасан үед л ачаална (10 000 геозонтой ч эхний ачаалал
// удаашрахгүй). Сонголт хөтөчид хадгалагдана.
import type { Map as MlMap } from 'maplibre-gl';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { listPlaces, toOverlay } from '@/places/places-api';
import { type Geofence, listGeofences } from './geofence-api';
import { attachGeofenceLayer } from './geofence-layer';

const listeners = new Set<() => void>();
const readKey = (key: string): boolean => {
  try {
    return window.localStorage.getItem(key) === 'on';
  } catch {
    return false;
  }
};
const subscribe = (cb: () => void): (() => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

const LAYERS: Record<'geofences' | 'places', { label: string; load: () => Promise<Geofence[]> }> = {
  geofences: { label: 'Геозон', load: () => listGeofences() },
  places: { label: 'Цэг', load: () => listPlaces().then((l) => l.map(toOverlay)) },
};

export function GeofenceToggle({ map, kind }: { map: MlMap | null; kind: 'geofences' | 'places' }) {
  const { label, load } = LAYERS[kind];
  const key = `nomada.map.${kind}`;
  const on = useSyncExternalStore(
    subscribe,
    () => readKey(key),
    () => false,
  );
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!on || !map) return;
    let cancelled = false;
    let detach: (() => void) | undefined;
    load().then(
      (list) => {
        if (cancelled) return;
        const layer = attachGeofenceLayer(map, { prefix: kind, dots: kind === 'places' });
        layer.setData(list);
        detach = layer.detach;
        setFailed(false);
      },
      (err: unknown) => {
        if (cancelled) return;
        console.warn(`${label} ачаалагдсангүй:`, err);
        setFailed(true);
      },
    );
    return () => {
      cancelled = true;
      detach?.();
    };
  }, [on, map, load, kind, label]);

  return (
    <div className="nm-segmented">
      <button
        type="button"
        aria-pressed={on}
        title={failed && on ? `${label} ачаалж чадсангүй. Унтрааж асаагаад дахин оролдоно уу` : `${label} харуулах`}
        onClick={() => {
          setFailed(false);
          try {
            window.localStorage.setItem(key, on ? 'off' : 'on');
          } catch {
            // Хадгалах боломжгүй хөтөч: сонголт өөрчлөгдөхгүй.
          }
          listeners.forEach((l) => {
            l();
          });
        }}
      >
        {label}
        {failed && on && <span role="alert"> · алдаа</span>}
      </button>
    </div>
  );
}
