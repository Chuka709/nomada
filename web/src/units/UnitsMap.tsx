'use client';
// Суурь газрын зураг + машины давхарга. Эхний төлөвийг `/api/v1/states`-оос татаж store-д хийнэ; газрын
// зураг store-ийг шууд сонсоно. React state-д зөвхөн тоо ба алдааны мессеж.
import type { Map as MlMap } from 'maplibre-gl';
import { useCallback, useEffect, useRef, useState } from 'react';
import MongoliaMap from '@/map/MongoliaMap';
import { AuthRequiredError, loadAllStates } from './load-states';
import { attachUnitsLayer } from './units-layer';
import { createUnitsStore } from './units-store';

export default function UnitsMap() {
  const [store] = useState(createUnitsStore);
  const detach = useRef<(() => void) | undefined>(undefined);
  const [summary, setSummary] = useState<string>('Машинуудыг ачаалж байна…');
  const [error, setError] = useState<string | null>(null);

  // Компонент амьд эсэх: map-ийн `onReady` → async import дуусахаас өмнө unmount болбол (map устсан) давхарга нэмэхгүй.
  const alive = useRef(false);

  useEffect(() => {
    let cancelled = false;
    alive.current = true;
    loadAllStates()
      .then(({ states, rejected }) => {
        if (cancelled) return;
        store.getState().replaceAll(states);
        const placed = states.filter((s) => s.position).length;
        setSummary(`${String(states.length)} машин, ${String(placed)} нь газрын зураг дээр`);
        if (rejected > 0) console.warn(`${String(rejected)} машины төлөв хэлбэр буруу тул алгассан`);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof AuthRequiredError) {
          // /auth/login нь Keycloak руу 302 хийдэг route handler — client navigation биш, бүтэн шилжилт хэрэгтэй.
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination
          window.location.assign(`/auth/login?to=${encodeURIComponent(window.location.pathname)}`);
          return;
        }
        console.error(err);
        setSummary('');
        setError(err instanceof Error ? err.message : 'Машинуудыг ачаалж чадсангүй');
      });
    return () => {
      cancelled = true;
      alive.current = false;
      detach.current?.();
      detach.current = undefined;
    };
  }, [store]);

  const onReady = useCallback(
    (map: MlMap) => {
      void import('maplibre-gl').then(({ Popup }) => {
        if (!alive.current) return;
        const popup = new Popup({ closeButton: true, maxWidth: '280px' });
        detach.current = attachUnitsLayer(map, store, (html, at) => {
          popup.setLngLat(at).setHTML(html).addTo(map);
        });
      });
    },
    [store],
  );

  return (
    <>
      <MongoliaMap onReady={onReady} />
      {(summary || error) && (
        <p
          role={error ? 'alert' : 'status'}
          style={{
            position: 'absolute',
            top: 52,
            left: 10,
            margin: 0,
            padding: '6px 10px',
            borderRadius: 6,
            font: '13px system-ui, sans-serif',
            background: error ? '#fff3f3' : 'rgba(255,255,255,0.92)',
            color: error ? '#9b1c1c' : 'inherit',
            boxShadow: '0 1px 4px rgba(0,0,0,0.2)',
          }}
        >
          {error ?? summary}
        </p>
      )}
    </>
  );
}
