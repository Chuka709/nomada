import { describe, expect, it } from 'vitest';
import { UNIT_ICONS } from '@/ui/unit-visuals';
import { iconImageId, parseIconImageId } from '@/units/icon-image';
import { iconOf, loadAllUnits } from '@/units/unit-info';
import { countUnits, createUnitsStore, toFeatureCollection } from '@/units/units-store';
import type { UnitState } from '@/units/unit-state';

const uid = (n: number): string => `019b76e9-ea43-79a3-b257-${n.toString().padStart(12, '0')}`;
const state = (n: number): UnitState => ({
  unit_id: uid(n),
  device_time: '2026-12-15T10:00:00.000Z',
  position: { lat: 47.9, lon: 106.9, speed_kmh: 10, course_deg: 0 },
  moving: true,
  connection: { status: 'online' },
});

describe('icon-ы зураг', () => {
  it('ID-г үүсгэж задлана; танихгүй icon → pin; буруу ID → null', () => {
    expect(iconImageId('excavator', '#1a1f1c')).toBe('unit-icon:excavator:1a1f1c');
    expect(parseIconImageId('unit-icon:excavator:1a1f1c')).toEqual({ icon: 'excavator', ink: '#1a1f1c' });
    expect(iconImageId('unicorn', '#ffffff')).toBe('unit-icon:pin:ffffff');
    for (const bad of ['excavator:1a1f1c', 'unit-icon:unicorn:ffffff', 'unit-icon:car:red', 'unit-icon:car']) {
      expect(parseIconImageId(bad), bad).toBeNull();
    }
  });

  it('каталогийн бүх node нь path (газрын зургийн зураг зөвхөн path зурдаг)', () => {
    for (const [key, def] of Object.entries(UNIT_ICONS)) {
      for (const [tag] of def.nodes) expect(tag, key).toBe('path');
    }
  });
});

describe('машины бүртгэл → газрын зураг', () => {
  it('icon хоосон бол төрлөөс; тэр ч үгүй бол pin', () => {
    expect(iconOf({ id: uid(1), name: 'a', icon: 'crane-truck', type: 'truck' })).toBe('crane-truck');
    expect(iconOf({ id: uid(1), name: 'a', icon: null, type: 'special' })).toBe('excavator');
    expect(iconOf({ id: uid(1), name: 'a', type: 'other' })).toBe('pin');
    expect(iconOf(undefined)).toBe('pin');
  });

  it('нэр, дугаар, өнгө, icon feature-т орно; бүртгэлгүй машин — мөнгөлөг, pin', () => {
    const store = createUnitsStore();
    store.getState().replaceAll([state(1), state(2)]);
    store
      .getState()
      .setInfo([
        { id: uid(1), name: 'Экскаватор 3', plate_number: '1234УБА', type: 'special', icon: null, color: 'yellow' },
      ]);
    const [a, b] = toFeatureCollection(store.getState().units, store.getState().info).features;
    expect(a?.properties).toMatchObject({ name: 'Экскаватор 3', plate: '1234УБА' });
    expect(a?.properties.img).toMatch(/^unit-icon:excavator:[0-9a-f]{6}$/);
    expect(a?.properties.color).toMatch(/^#[0-9a-f]{6}$/);
    expect(b?.properties).toMatchObject({ name: '', plate: '' });
    expect(b?.properties.img).toMatch(/^unit-icon:pin:/);
    expect(b?.properties.color).not.toBe(a?.properties.color);
  });

  it('идэвхгүй машин газрын зураг ба тоонд орохгүй', () => {
    const store = createUnitsStore();
    store.getState().replaceAll([state(1), state(2), { ...state(3), position: null }]);
    store.getState().setInfo([{ id: uid(1), name: 'a', active: false }]);
    const { units, info } = store.getState();
    expect(toFeatureCollection(units, info).features.map((f) => f.properties.id)).toEqual([uid(2)]);
    expect(countUnits(units, info)).toEqual({ total: 2, placed: 1 });
  });

  it('loadAllUnits: cursor-оор, fields-тэй; буруу мөрийг алгасна; 401 → нэвтрэх', async () => {
    const urls: string[] = [];
    const bodies = [
      { data: [{ id: uid(1), name: 'a', icon: 'car' }, { id: 'буруу' }], next_cursor: 'c1' },
      { data: [{ id: uid(2), name: 'b', color: 'red' }], next_cursor: null },
    ];
    let i = 0;
    const fetchFn: typeof fetch = (url) => {
      urls.push(typeof url === 'string' ? url : url instanceof URL ? url.href : url.url);
      return Promise.resolve(Response.json(bodies[i++]));
    };
    const list = await loadAllUnits(fetchFn);
    expect(list.map((u) => u.id)).toEqual([uid(1), uid(2)]);
    expect(urls[0]).toBe(
      '/api/v1/units?limit=1000&fields=name%2Cplate_number%2Ctype%2Cicon%2Ccolor%2Cactive%2Cgroup_ids%2Cignition_sensor%2Ctags',
    );
    expect(urls[1]).toContain('&after=c1');

    const unauth: typeof fetch = () => Promise.resolve(new Response('{}', { status: 401 }));
    await expect(loadAllUnits(unauth)).rejects.toMatchObject({ name: 'AuthRequiredError' });
    const broken: typeof fetch = () => Promise.resolve(new Response('nope', { status: 200 }));
    await expect(loadAllUnits(broken)).rejects.toMatchObject({ name: 'UnitsInfoError' });
  });
});
