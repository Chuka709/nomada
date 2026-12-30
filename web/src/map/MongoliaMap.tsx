'use client';
// Монголын суурь газрын зураг (PMTiles, өөрийн tile сервер). Эх: суурь газрын зургийн багц
// (web/MongoliaMap.tsx). maplibre-gl, pmtiles-ийг useEffect дотор lazy ачаална: эхний JS-ийн төсөвт
// орохгүй (docs/15: ≤ 250 KB gzip), SSR-д хүрэхгүй.
//
// Машины давхаргыг энд React state-ээр дамжуулахгүй (docs/14): `onReady`-ээр авсан map дээр store шууд
// `source.setData` хийнэ.
import { t } from '@/i18n/t';
import { inMiles } from '@/ui/units';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { Map as MlMap } from 'maplibre-gl';
import { useEffect, useRef, useState } from 'react';
import { loadMapStyle } from './load-style';
import { Map3DControl } from './map3d';

// Next.js зөвхөн `process.env.NEXT_PUBLIC_X` (цэгтэй) хэлбэрийг build-д шингээнэ — [''] биш.
export const MAP_BASE = process.env.NEXT_PUBLIC_MAP_BASE ?? 'http://localhost:8082/';

interface Props {
  center?: [number, number];
  zoom?: number;
  /** false бол 3D товч гарахгүй */
  show3DButton?: boolean;
  /** Жижиг цонх: томруулах товч, масштабгүй; мэдрэгч дэлгэцэд нэг хуруу хуудсыг, хоёр хуруу зургийг гүйлгэнэ. */
  compact?: boolean;
  className?: string;
  /** Хэв маяг бүрэн ачаалагдсаны дараа нэг удаа (давхарга нэмэхэд). */
  onReady?: (map: MlMap) => void;
}

let protocolAdded = false;

/** Эх сурвалжийн бичвэрийг эхнээс нь ⓘ товч болгож хураана (maplibre анх дэлгэж, зургийг халхалдаг). Дарж нээнэ. */
function collapseCredit(map: MlMap): void {
  const collapse = () => {
    const credit = map.getContainer().querySelector('.maplibregl-ctrl-attrib');
    // maplibre эх сурвалж мэдэгдмэгц нэг л удаа дэлгэнэ; түүнийг нь хураагаад цааш хэрэглэгчийн сонголтод үлдээнэ.
    if (!credit?.classList.contains('maplibregl-compact-show')) return;
    credit.classList.remove('maplibregl-compact-show');
    credit.removeAttribute('open');
    map.off('styledata', collapse);
    map.off('sourcedata', collapse);
  };
  map.on('styledata', collapse);
  map.on('sourcedata', collapse);
}

export default function MongoliaMap({
  center = [104.5, 46.8],
  zoom = 4.6,
  show3DButton = true,
  compact = false,
  className,
  onReady,
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  // Эхний утгууд: газрын зургийг нэг л удаа үүсгэнэ (дараагийн өөрчлөлт map.easeTo-оор).
  const init = useRef({ center, zoom, show3DButton, compact, onReady });

  useEffect(() => {
    // Объект: async функц дотор TS «үргэлж false» гэж нарийсгахгүй (cleanup өөрчилнө).
    const life = { cancelled: false };
    let map: MlMap | undefined;
    const { center: c, zoom: z, show3DButton: with3D, compact: small, onReady: ready } = init.current;

    void (async () => {
      const [ml, { Protocol }, style] = await Promise.all([
        import('maplibre-gl'),
        import('pmtiles'),
        loadMapStyle(MAP_BASE),
      ]);
      if (life.cancelled || !ref.current) return;
      if (!protocolAdded) {
        // scripts/copy-maplibre-worker.mjs-ийн хуулсан worker (Turbopack-д import.meta.url-ийн хөрш алга).
        ml.setWorkerUrl(`/maplibre/${ml.getVersion()}/maplibre-gl-worker.mjs`);
        ml.addProtocol('pmtiles', new Protocol().tile);
        protocolAdded = true;
      }
      map = new ml.Map({
        container: ref.current,
        style,
        center: c,
        zoom: z,
        attributionControl: { compact: true },
        cooperativeGestures: small && window.matchMedia('(pointer: coarse)').matches,
        locale: { 'CooperativeGesturesHandler.MobileHelpText': t('Зургийг хоёр хуруугаар гүйлгэнэ үү') },
      });
      collapseCredit(map);
      if (!small) {
        map.addControl(new ml.NavigationControl(), 'top-right');
        map.addControl(new ml.ScaleControl({ unit: inMiles() ? 'imperial' : 'metric' }), 'bottom-left');
      }
      if (with3D && !small) map.addControl(new Map3DControl(), 'top-right');
      const m = map;
      m.once('load', () => {
        if (!life.cancelled) ready?.(m);
      });
    })().catch((err: unknown) => {
      if (life.cancelled) return;
      console.error('Газрын зураг ачаалж чадсангүй:', err);
      setError(err instanceof Error ? err.message : t('Газрын зураг ачаалж чадсангүй'));
    });

    return () => {
      life.cancelled = true;
      map?.remove();
    };
  }, []);

  return (
    <div className={className} style={{ position: 'relative', width: '100%', height: '100%' }}>
      <div ref={ref} style={{ position: 'absolute', inset: 0 }} />
      {error && (
        <div role="alert" className="nm-notice nm-notice--danger map-error map-error--map">
          <div>
            <div className="nm-notice__title">{t('Газрын зураг ачаалж чадсангүй')}</div>
            {error}
          </div>
        </div>
      )}
    </div>
  );
}
