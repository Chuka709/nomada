'use client';
import { deleteGeofence, type Geofence, KIND_LABEL, listGeofences, matchGeofences } from './geofence-api';
import GeofenceEditor from './GeofenceEditor';
import { formatArea, formatLength, pathLength, ringArea } from './geometry';
import { MapItemsView, type MapItemType } from './MapItemsView';

function summary(g: Geofence): string {
  const geo = g.geometry;
  switch (geo.type) {
    case 'Point':
      return `${KIND_LABEL.circle} · радиус ${formatLength(g.radius_m ?? 0)}`;
    case 'LineString':
      return `${KIND_LABEL.corridor} · ${formatLength(pathLength(geo.coordinates, false))}, өргөн ${formatLength(g.width_m ?? 0)}`;
    case 'Polygon':
    case 'MultiPolygon': {
      // Гадна хүрээнээс нүхийг хасна.
      const polys = geo.type === 'Polygon' ? [geo.coordinates] : geo.coordinates;
      const area = polys.reduce((n, p) => n + p.reduce((a, r, i) => a + (i === 0 ? 1 : -1) * ringArea(r), 0), 0);
      return `${KIND_LABEL.polygon} · ${formatArea(area)}`;
    }
  }
}

const TYPE: MapItemType<Geofence> = {
  prefix: 'geofences',
  title: 'Геозон',
  newLabel: 'Шинэ геозон',
  searchLabel: 'Нэр, кодоор хайх',
  empty: 'Агуулах, уурхай, тогтмол зам зэрэг хяналт хэрэгтэй газраа газрын зураг дээр зурна уу.',
  list: () => listGeofences(),
  remove: (id) => deleteGeofence(id),
  match: matchGeofences,
  overlay: (g) => g,
  summary,
  Editor: GeofenceEditor,
};

export default function GeofencesView() {
  return <MapItemsView type={TYPE} />;
}
