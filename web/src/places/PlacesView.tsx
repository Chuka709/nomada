'use client';
import { formatLength } from '@/geofences/geometry';
import { MapItemsView, type MapItemType } from '@/geofences/MapItemsView';
import PlaceEditor from './PlaceEditor';
import { deletePlace, listPlaces, matchPlaces, type Place, toOverlay } from './places-api';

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
      {p.phone && (
        <p>
          <a href={`tel:${p.phone.replace(/[^\d+]/g, '')}`}>{p.phone}</a>
        </p>
      )}
    </>
  ),
  Editor: PlaceEditor,
};

export default function PlacesView() {
  return <MapItemsView type={TYPE} />;
}
