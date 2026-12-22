'use client';
// Мониторингийн газрын зурагт геозонуудыг харуулах/нуух товч. Асаасан үед л ачаална (10 000 геозонтой ч эхний ачаалал
// удаашрахгүй). Сонголт хөтөчид хадгалагдана.
import type { Map as MlMap } from 'maplibre-gl';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { listGeofences } from './geofence-api';
import { attachGeofenceLayer } from './geofence-layer';

const KEY = 'nomada.map.geofences';
const listeners = new Set<() => void>();
const read = (): boolean => {
  try {
    return window.localStorage.getItem(KEY) === 'on';
  } catch {
    return false;
  }
};
const subscribe = (cb: () => void): (() => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

export function GeofenceToggle({ map }: { map: MlMap | null }) {
  const on = useSyncExternalStore(subscribe, read, () => false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!on || !map) return;
    let cancelled = false;
    let detach: (() => void) | undefined;
    listGeofences().then(
      (list) => {
        if (cancelled) return;
        const layer = attachGeofenceLayer(map);
        layer.setData(list);
        detach = layer.detach;
        setFailed(false);
      },
      (err: unknown) => {
        if (cancelled) return;
        console.warn('Геозон ачаалагдсангүй:', err);
        setFailed(true);
      },
    );
    return () => {
      cancelled = true;
      detach?.();
    };
  }, [on, map]);

  return (
    <div className="nm-segmented">
      <button
        type="button"
        aria-pressed={on}
        title={failed && on ? 'Геозон ачаалж чадсангүй. Унтрааж асаагаад дахин оролдоно уу' : 'Геозонуудыг харуулах'}
        onClick={() => {
          setFailed(false);
          try {
            window.localStorage.setItem(KEY, on ? 'off' : 'on');
          } catch {
            // Хадгалах боломжгүй хөтөч: сонголт өөрчлөгдөхгүй.
          }
          listeners.forEach((l) => {
            l();
          });
        }}
      >
        Геозон
        {failed && on && <span role="alert"> · алдаа</span>}
      </button>
    </div>
  );
}
