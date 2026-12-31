import { describe, expect, it, vi } from 'vitest';
import { editorReducer, startEditor } from '../src/geofences/editor-state';
import {
  formatCoordinates,
  listPlaces,
  matchPlaces,
  parseCoordinates,
  phoneNumbers,
  type Place,
  toOverlay,
} from '../src/places/places-api';

const place = (p: Partial<Place>): Place => ({
  id: 'a',
  name: 'x',
  location: { lat: 47.9184, lon: 106.9177 },
  radius_m: 100,
  ...p,
});

describe('цэг', () => {
  it('координат: Google Maps-ийн хэлбэр, зай, цэг таслал; буруу → null', () => {
    const p = { lat: 47.9184, lon: 106.9177 };
    for (const t of ['47.9184, 106.9177', '47.9184,106.9177', ' 47.9184 106.9177 ', '47.9184; 106.9177']) {
      expect(parseCoordinates(t)).toEqual(p);
    }
    for (const t of ['', '47.9184', '106.9177, 47.9184', '47.9184, 181', 'abc, 106', '47,9184 106,9177']) {
      expect(parseCoordinates(t)).toBeNull();
    }
    expect(parseCoordinates(formatCoordinates(p))).toEqual(p);
  });

  it('газрын зургийн хэлбэр: радиустай тойрог, ижил цэгт ижил объект', () => {
    const p = place({ radius_m: 250 });
    expect(toOverlay(p)).toMatchObject({
      kind: 'circle',
      radius_m: 250,
      geometry: { type: 'Point', coordinates: [106.9177, 47.9184] },
    });
    expect(toOverlay(p)).toBe(toOverlay(p));
  });

  it('хайлт: нэр, код, хаяг, утсаар; нэрээр эрэмбэлнэ', () => {
    const l = [
      place({ id: '1', name: 'Номин', phone: '7700-1234' }),
      place({ id: '2', name: 'Агуулах', address: 'БЗД, 3-р хороо', external_id: 'WH-1' }),
    ];
    expect(matchPlaces(l, '').map((p) => p.id)).toEqual(['2', '1']);
    expect(matchPlaces(l, '1234').map((p) => p.id)).toEqual(['1']);
    expect(matchPlaces(l, 'бзд').map((p) => p.id)).toEqual(['2']);
    expect(matchPlaces(l, 'wh').map((p) => p.id)).toEqual(['2']);
  });

  it('утас: хэд хэдэн дугаарыг нийлүүлэхгүй', () => {
    expect(phoneNumbers('7700-0000, +976 9911 2233')).toEqual([
      { label: '7700-0000', href: 'tel:77000000' },
      { label: '+976 9911 2233', href: 'tel:+97699112233' },
    ]);
    expect(phoneNumbers('99112233; 9911 2233; 9911-2233').map((p) => p.label)).toEqual(Array(3).fill('9911-2233'));
    expect(phoneNumbers('')).toEqual([]);
  });

  it('шинэ цэг: нэг даралтаар тавигдана', () => {
    const s = startEditor({ kind: 'circle', points: [], radius: 100, width: 1 });
    expect(s.drawing).toBe(true);
    expect(editorReducer(s, { type: 'add', at: [106.9, 47.9] })).toMatchObject({
      drawing: false,
      shape: { points: [[106.9, 47.9]], radius: 100 },
    });
  });

  it('бүх хуудсыг татна', async () => {
    const res = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(res({ data: [place({ id: '1' })], next_cursor: 'n' }))
      .mockResolvedValueOnce(res({ data: [place({ id: '2' })], next_cursor: null }));
    expect((await listPlaces(f)).map((p) => p.id)).toEqual(['1', '2']);
    expect(f.mock.calls[1]?.[0]).toBe('/api/v1/places?limit=1000&after=n');
  });
});
