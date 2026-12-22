'use client';
import { formatLength } from '@/geofences/geometry';
import { MapItemsView, type MapItemType } from '@/geofences/MapItemsView';
import PlaceEditor from './PlaceEditor';
import {
  createPlaces,
  DEFAULT_PLACE_COLOR,
  deletePlace,
  listPlaces,
  matchPlaces,
  phoneNumbers,
  type Place,
  type PlaceInput,
  toOverlay,
} from './places-api';

const TYPE: MapItemType<Place> = {
  prefix: 'places',
  title: 'Цэг',
  newLabel: 'Шинэ цэг',
  searchLabel: 'Нэр, код, хаяг, утсаар хайх',
  empty: 'Харилцагч, агуулах, шатахуун түгээх газар зэрэг машин очдог газруудаа нэмнэ үү.',
  list: () => listPlaces(),
  remove: (id) => deletePlace(id),
  match: matchPlaces,
  overlay: toOverlay,
  summary: (p) => p.address ?? `радиус ${formatLength(p.radius_m)}`,
  details: (p) => (
    <>
      {p.address && <p className="nm-muted">Радиус {formatLength(p.radius_m)}</p>}
      {phoneNumbers(p.phone ?? '').map((n) => (
        <p key={n.label}>
          <a href={n.href}>{n.label}</a>
        </p>
      ))}
    </>
  ),
  Editor: PlaceEditor,
  toImport: {
    kinds: ['circle'],
    color: DEFAULT_PLACE_COLOR,
    other: 'Талбай, шугамыг «Геозон» хуудсанд импортолно.',
    body: (c) => {
      const [lon, lat] = c.geometry.type === 'Point' ? c.geometry.coordinates : [0, 0];
      return {
        name: c.name,
        location: { lat, lon },
        radius_m: c.radius_m,
        external_id: c.external_id,
        address: c.address,
        phone: c.phone,
        color: c.color,
        description: c.description,
      };
    },
    send: (items) => createPlaces(items as PlaceInput[]),
  },
};

export default function PlacesView() {
  return <MapItemsView type={TYPE} />;
}
