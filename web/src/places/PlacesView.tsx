'use client';
import { useEffect, useState } from 'react';
import { formatLength } from '@/geofences/geometry';
import { MapItemsView, type MapItemType } from '@/geofences/MapItemsView';
import { placeFields } from '@/units/unit-fields-api';
import { type FieldDef, formatCustom } from '@/units/units-list';
import PlaceEditor from './PlaceEditor';
import { PlacePhotos } from './PlacePhotos';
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

// Тодорхойлолтыг цэгийн жагсаалттай хамт нэг удаа ачаална; алдаатай бол утгууд л харагдахгүй.
let fieldDefs: Promise<FieldDef[]> = Promise.resolve([]);

function CustomValues({ place }: { place: Place }) {
  const [defs, setDefs] = useState<FieldDef[]>([]);
  useEffect(() => {
    let cancelled = false;
    void fieldDefs.then((d) => {
      if (!cancelled) setDefs(d);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const shown = defs.filter((d) => (place.custom_fields?.[d.key] ?? null) !== null);
  if (shown.length === 0) return null;
  return (
    <dl className="geo__custom">
      {shown.map((d) => (
        <div key={d.key}>
          <dt>{d.label}</dt>
          <dd>{formatCustom(d, place.custom_fields?.[d.key])}</dd>
        </div>
      ))}
    </dl>
  );
}

const TYPE: MapItemType<Place> = {
  prefix: 'places',
  title: 'Цэг',
  newLabel: 'Шинэ цэг',
  searchLabel: 'Нэр, код, хаяг, утсаар хайх',
  empty: 'Харилцагч, агуулах, шатахуун түгээх газар зэрэг машин очдог газруудаа нэмнэ үү.',
  list: () => {
    fieldDefs = placeFields.list().catch((err: unknown) => {
      console.warn('Цэгийн нэмэлт талбар ачаалагдсангүй:', err);
      return [];
    });
    return listPlaces();
  },
  remove: (id) => deletePlace(id),
  match: matchPlaces,
  overlay: toOverlay,
  summary: (p) => p.address ?? `радиус ${formatLength(p.radius_m)}`,
  details: (p, canEdit) => (
    <>
      {p.address && <p className="nm-muted">Радиус {formatLength(p.radius_m)}</p>}
      {phoneNumbers(p.phone ?? '').map((n) => (
        <p key={n.label}>
          <a href={n.href}>{n.label}</a>
        </p>
      ))}
      <CustomValues place={p} />
      <PlacePhotos placeId={p.id} name={p.name} canEdit={canEdit} />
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
