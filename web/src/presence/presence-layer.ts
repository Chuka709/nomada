// Сонгосон цэг ба хүрээ.
import type { GeoJSONSource, Map as MlMap } from 'maplibre-gl';
import { circleRing, type LngLat } from '@/geofences/geometry';

const ID = 'presence';
const color = (name: string, fallback: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

/** Хүрээг бүтнээр нь үзүүлнэ. `ifNeeded`: ялгарахуйц, дэлгэцэд багтсан бол зургийг хөдөлгөхгүй. */
export function showArea(map: MlMap, center: LngLat, radius: number, ifNeeded = false): void {
  const ring = circleRing(center, radius, 4);
  const [east, north, west, south] = [ring[0], ring[1], ring[2], ring[3]] as [LngLat, LngLat, LngLat, LngLat];
  const [width, box] = [map.project(east).x - map.project(west).x, map.getContainer()];
  if (ifNeeded && width >= 24 && width <= Math.min(box.clientWidth, box.clientHeight)) return;
  map.fitBounds([west[0], south[1], east[0], north[1]], { padding: 60, maxZoom: 17, duration: 600 });
}

export function attachPresenceLayer(map: MlMap): (center: LngLat, radius: number) => void {
  const brand = color('--brand', '#0b6b61');
  map.addSource(ID, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: `${ID}-area`,
    type: 'fill',
    source: ID,
    filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'fill-color': brand, 'fill-opacity': 0.15 },
  });
  map.addLayer({
    id: `${ID}-line`,
    type: 'line',
    source: ID,
    filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'line-color': brand, 'line-width': 2 },
  });
  map.addLayer({
    id: `${ID}-point`,
    type: 'circle',
    source: ID,
    filter: ['==', ['geometry-type'], 'Point'],
    paint: {
      'circle-color': brand,
      'circle-radius': 5,
      'circle-stroke-color': color('--surface-raised', '#ffffff'),
      'circle-stroke-width': 2,
    },
  });
  return (center, radius) => {
    void map.getSource<GeoJSONSource>(ID)?.setData({
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [circleRing(center, radius)] } },
        { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: center } },
      ],
    });
  };
}
