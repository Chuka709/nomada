'use client';
import { t } from '@/i18n/t';
import {
  createGeofences,
  DEFAULT_COLOR,
  deleteGeofence,
  type Geofence,
  type GeofenceBatchItem,
  KIND_LABEL,
  listGeofences,
  matchGeofences,
} from './geofence-api';
import GeofenceEditor from './GeofenceEditor';
import { formatArea, formatLength, pathLength, ringArea } from './geometry';
import { MapItemsView, type MapItemType } from './MapItemsView';

function summary(g: Geofence): string {
  const geo = g.geometry;
  switch (geo.type) {
    case 'Point':
      return t('{0} · радиус {1}', KIND_LABEL.circle, formatLength(g.radius_m ?? 0));
    case 'LineString':
      return t(
        '{0} · {1}, өргөн {2}',
        KIND_LABEL.corridor,
        formatLength(pathLength(geo.coordinates, false)),
        formatLength(g.width_m ?? 0),
      );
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
  title: t('Геозон'),
  newLabel: t('Шинэ геозон'),
  searchLabel: t('Нэр, кодоор хайх'),
  empty: t('Агуулах, уурхай, тогтмол зам зэрэг хяналт хэрэгтэй газраа газрын зураг дээр зурна уу.'),
  list: () => listGeofences(),
  remove: (id) => deleteGeofence(id),
  match: matchGeofences,
  overlay: (g) => g,
  grouped: true,
  summary,
  Editor: GeofenceEditor,
  toImport: {
    kinds: ['polygon', 'circle', 'corridor'],
    color: DEFAULT_COLOR,
    other: '',
    body: (c, group) => ({
      name: c.name,
      kind: c.kind,
      geometry: c.geometry,
      color: c.color,
      description: c.description,
      ...(group ? { groups: [group] } : {}),
      ...(c.external_id ? { external_id: c.external_id } : {}),
      ...(c.kind === 'circle' ? { radius_m: c.radius_m } : {}),
      ...(c.kind === 'corridor' ? { width_m: c.width_m } : {}),
    }),
    send: (items) => createGeofences(items as GeofenceBatchItem[]),
  },
};

export default function GeofencesView() {
  return <MapItemsView type={TYPE} />;
}
