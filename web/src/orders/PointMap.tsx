'use client';
// Нэг цэгийн жижиг газрын зураг: захиалгын байршлыг харах, эсвэл дарж/чирж тэмдэглэх.
import type { Map as MlMap, Marker } from 'maplibre-gl';
import { useEffect, useRef, useState } from 'react';
import MongoliaMap from '@/map/MongoliaMap';
import type { Location } from './orders-api';

const UB: [number, number] = [106.9177, 47.9184];

export default function PointMap({
  value,
  onChange,
  label,
  near,
}: {
  value: Location | null;
  /** Байхгүй бол зөвхөн харна. */
  onChange?: ((p: Location) => void) | undefined;
  label: string;
  /** Тэмдэглэгээгүй үед нээх газар. */
  near?: Location | null | undefined;
}) {
  const start = value ?? near;
  const [map, setMap] = useState<MlMap | null>(null);
  const change = useRef(onChange);
  useEffect(() => {
    change.current = onChange;
  });
  const marker = useRef<Marker | null>(null);
  const editable = onChange !== undefined;
  const [lat, lon] = [value?.lat, value?.lon];

  useEffect(() => {
    if (!map || !editable) return;
    const click = (e: { lngLat: { lat: number; lng: number } }) => {
      change.current?.({ lat: e.lngLat.lat, lon: e.lngLat.lng });
    };
    map.on('click', click);
    map.getCanvas().style.cursor = 'crosshair';
    return () => {
      map.off('click', click);
      map.getCanvas().style.cursor = '';
    };
  }, [map, editable]);

  useEffect(() => {
    if (!map) return;
    const life = { cancelled: false };
    void (async () => {
      const { Marker: M } = await import('maplibre-gl');
      if (life.cancelled) return;
      marker.current?.remove();
      marker.current = null;
      if (lat === undefined || lon === undefined) return;
      const el = document.createElement('div');
      el.className = 'ord-pin';
      // Хэлбэр нь дотор элементэд: гаднахын `transform`-ыг maplibre байрлалд ашигладаг.
      el.append(document.createElement('span'));
      const m = new M({ element: el, anchor: 'bottom', draggable: editable }).setLngLat([lon, lat]).addTo(map);
      m.on('dragend', () => {
        const p = m.getLngLat();
        change.current?.({ lat: p.lat, lon: p.lng });
      });
      marker.current = m;
      // Дэлгэцэд харагдаж байвал зургийг хөдөлгөхгүй: дарсан газар нь үсрэхгүй.
      if (!map.getBounds().contains([lon, lat]) || map.getZoom() < 9) {
        map.easeTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 14), duration: 500 });
      }
    })();
    return () => {
      life.cancelled = true;
    };
  }, [map, lat, lon, editable]);

  return (
    <div className="ord-map" role="group" aria-label={label}>
      <MongoliaMap
        center={start ? [start.lon, start.lat] : UB}
        zoom={value ? 14 : 10.5}
        show3DButton={false}
        onReady={setMap}
      />
    </div>
  );
}
