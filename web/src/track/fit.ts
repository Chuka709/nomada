// Замыг самбаруудад халхлагдаагүй хэсэгт багтаана.
import type { Map as MlMap, PaddingOptions } from 'maplibre-gl';
import type { Track } from './track-api';

/** app.css-ийн утасны хязгаар: баруун талын самбар байхгүй, доод самбар өндөр. */
const NARROW_PX = 640;

/** Газрын зургаас том зай өгвөл MapLibre огт хөдлөхгүй — хэмжээнд нь багтаана. */
export function fitPadding(w: number, h: number, right: number): PaddingOptions {
  const narrow = w <= NARROW_PX;
  return {
    top: Math.min(narrow ? 110 : 100, h * 0.2),
    bottom: narrow ? Math.min(330, h * 0.58) : Math.min(260, h * 0.45),
    left: Math.min(60, w * 0.1),
    right: narrow ? w * 0.15 : Math.min(right, w * 0.65),
  };
}

export function fitTracks(map: MlMap, tracks: Iterable<Track>, right: number): void {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const tr of tracks) {
    for (let i = 0; i < tr.length; i++) {
      const la = tr.lat[i] ?? 0;
      const lo = tr.lon[i] ?? 0;
      if (la < minLat) minLat = la;
      if (la > maxLat) maxLat = la;
      if (lo < minLon) minLon = lo;
      if (lo > maxLon) maxLon = lo;
    }
  }
  if (minLat > maxLat) return;
  const { clientWidth, clientHeight } = map.getContainer();
  map.fitBounds(
    [
      [minLon, minLat],
      [maxLon, maxLat],
    ],
    { padding: fitPadding(clientWidth, clientHeight, right), maxZoom: 15, duration: 600 },
  );
}
