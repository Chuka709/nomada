'use client';
// Мониторингийн газрын зурагт геозон, цэгүүдийг харуулах/нуух товч. Асаасан үед л ачаална (10 000 геозонтой ч эхний ачаалал
// удаашрахгүй). Сонголт хөтөчид хадгалагдана.
import { t } from '@/i18n/t';
import type { Map as MlMap } from 'maplibre-gl';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { listPlaces, toOverlay } from '@/places/places-api';
import { type Geofence, listGeofences } from './geofence-api';
import { ALL, type GeofenceGroup, inGroup, listGeofenceGroups, NONE, validFilter } from './geofence-groups-api';
import { attachGeofenceLayer } from './geofence-layer';

const listeners = new Set<() => void>();
const readKey = (key: string): string => {
  try {
    return window.localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
};
const writeKey = (key: string, value: string): void => {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Хадгалах боломжгүй хөтөч: сонголт өөрчлөгдөхгүй.
  }
  listeners.forEach((l) => {
    l();
  });
};
const subscribe = (cb: () => void): (() => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

interface Data {
  list: Geofence[];
  groups: GeofenceGroup[];
}
const LAYERS: Record<'geofences' | 'places', { label: string; load: () => Promise<Data> }> = {
  geofences: {
    label: t('Геозон'),
    load: async () => {
      // Бүлэг ачаалагдахгүй байсан ч геозон харагдана.
      const [list, groups] = await Promise.all([listGeofences(), listGeofenceGroups().catch(() => [])]);
      return { list, groups };
    },
  },
  places: { label: t('Цэг'), load: () => listPlaces().then((l) => ({ list: l.map(toOverlay), groups: [] })) },
};
const noStored = (): string => '';

export function GeofenceToggle({ map, kind }: { map: MlMap | null; kind: 'geofences' | 'places' }) {
  const { label, load } = LAYERS[kind];
  const key = `nomada.map.${kind}`;
  const groupKey = `${key}.group`;
  const on = useSyncExternalStore(subscribe, () => readKey(key), noStored) === 'on';
  const stored = useSyncExternalStore(subscribe, () => readKey(groupKey), noStored);
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!on) return;
    let cancelled = false;
    load().then(
      (d) => {
        if (cancelled) return;
        setData(d);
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
    };
  }, [on, load, label]);

  const groups = data?.groups ?? [];
  const filter = validFilter(stored, groups);
  useEffect(() => {
    if (!on || !map || !data) return;
    const layer = attachGeofenceLayer(map, { prefix: kind, dots: kind === 'places' });
    layer.setData(data.list.filter((g) => inGroup(g.groups, filter)));
    return layer.detach;
  }, [on, map, data, filter, kind]);

  return (
    <div className="nm-segmented">
      <button
        type="button"
        aria-pressed={on}
        title={
          failed && on ? t('{0} ачаалж чадсангүй. Унтрааж асаагаад дахин оролдоно уу', label) : t('{0} харуулах', label)
        }
        onClick={() => {
          setFailed(false);
          writeKey(key, on ? 'off' : 'on');
        }}
      >
        {label}
        {failed && on && <span role="alert"> {t('· алдаа')}</span>}
      </button>
      {on && groups.length > 0 && (
        <select
          className="geo-groups__map"
          aria-label={t('Геозоны бүлэг')}
          value={filter}
          onChange={(e) => {
            writeKey(groupKey, e.target.value);
          }}
        >
          <option value={ALL}>{t('Бүх бүлэг')}</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
          <option value={NONE}>{t('Бүлэггүй')}</option>
        </select>
      )}
    </div>
  );
}
