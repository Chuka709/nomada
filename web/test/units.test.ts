import { describe, expect, it } from 'vitest';
import { AuthRequiredError, loadAllStates, StatesError, TenantBlockedError } from '@/units/load-states';
import { escapeHtml } from '@/units/units-layer';
import { createUnitsStore, toFeatureCollection } from '@/units/units-store';
import { parseStates, type UnitState } from '@/units/unit-state';

const uid = (n: number): string => `019b76e9-ea43-79a3-b257-${n.toString().padStart(12, '0')}`;
const state = (n: number, over: Partial<UnitState> = {}): UnitState => ({
  unit_id: uid(n),
  device_time: '2026-12-15T10:00:00.000Z',
  position: { lat: 47.9, lon: 106.9, speed_kmh: 42.4, course_deg: 90 },
  moving: true,
  connection: { status: 'online' },
  ...over,
});

const pages = (...bodies: unknown[]): { fetchFn: typeof fetch; urls: string[] } => {
  const urls: string[] = [];
  let i = 0;
  const fetchFn: typeof fetch = (url) => {
    urls.push(typeof url === 'string' ? url : url instanceof URL ? url.href : url.url);
    const body = bodies[i++];
    return Promise.resolve(
      typeof body === 'number' ? new Response('{}', { status: body }) : Response.json(body),
    );
  };
  return { fetchFn, urls };
};

describe('parseStates', () => {
  it('буруу мөрийг алгасаж, бусдыг үлдээнэ', () => {
    const r = parseStates([state(1), { unit_id: 'x' }, { ...state(2), position: { lat: 200, lon: 0 } }]);
    expect(r.states.map((s) => s.unit_id)).toEqual([uid(1)]);
    expect(r.rejected).toBe(2);
  });
});

describe('loadAllStates', () => {
  it('cursor-оор дуустал татна', async () => {
    const { fetchFn, urls } = pages(
      { data: [state(1)], next_cursor: 'c1' },
      { data: [state(2)], next_cursor: null },
    );
    const r = await loadAllStates(fetchFn);
    expect(r.states).toHaveLength(2);
    expect(urls[0]).toBe('/api/v1/states?limit=1000');
    expect(urls[1]).toBe('/api/v1/states?limit=1000&after=c1');
  });

  it('402/403 + tenant code → TenantBlockedError (блокийн төрөлтэй)', async () => {
    const reply = (status: number, code: string): typeof fetch => () =>
      Promise.resolve(Response.json({ statusCode: status, code }, { status }));
    await expect(loadAllStates(reply(402, 'tenant_soft_blocked'))).rejects.toMatchObject({
      name: 'TenantBlockedError',
      block: 'soft_blocked',
    });
    const suspended = loadAllStates(reply(403, 'tenant_suspended'));
    await expect(suspended).rejects.toBeInstanceOf(TenantBlockedError);
    await expect(loadAllStates(reply(403, 'tenant_suspended'))).rejects.toMatchObject({ block: 'suspended' });
    // Код танихгүй 403 → энгийн эрхгүй алдаа.
    await expect(loadAllStates(reply(403, 'forbidden'))).rejects.toThrow(/эрхгүй/);
    await expect(loadAllStates(reply(402, 'other'))).rejects.toBeInstanceOf(StatesError);
  });

  it('401 → нэвтрэх, 403/500/хэлбэр буруу → ойлгомжтой алдаа', async () => {
    await expect(loadAllStates(pages(401).fetchFn)).rejects.toBeInstanceOf(AuthRequiredError);
    await expect(loadAllStates(pages(403).fetchFn)).rejects.toThrow(/эрхгүй/);
    await expect(loadAllStates(pages(500).fetchFn)).rejects.toThrow(/HTTP 500/);
    await expect(loadAllStates(pages({ items: [] }).fetchFn)).rejects.toBeInstanceOf(StatesError);
  });

  it('cursor эргэлдвэл хязгаар дээр зогсоно', async () => {
    const loop: typeof fetch = () => Promise.resolve(Response.json({ data: [], next_cursor: 'same' }));
    await expect(loadAllStates(loop)).rejects.toThrow(/хуудас/);
  });
});

describe('units store → GeoJSON', () => {
  it('байршилгүй машиныг газрын зурагт гаргахгүй; төлөв, хурдыг тооцно', () => {
    const store = createUnitsStore();
    store.getState().replaceAll([
      state(1),
      state(2, { moving: false }),
      state(3, { connection: { status: 'offline' }, moving: false }),
      state(4, { position: null, connection: { status: 'never_connected' }, moving: false, device_time: null }),
    ]);
    const fc = toFeatureCollection(store.getState().units);
    expect(fc.features.map((f) => f.properties.status)).toEqual(['moving', 'stopped', 'offline']);
    expect(fc.features[0]?.properties.speed).toBe(42);
    expect(fc.features[0]?.geometry.coordinates).toEqual([106.9, 47.9]);
  });

  it('upsert нь зөвхөн өгсөн машиныг сольж, сонсогчид мэдэгдэнэ', () => {
    const store = createUnitsStore();
    store.getState().replaceAll([state(1), state(2)]);
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    store.getState().upsert([state(2, { moving: false })]);
    store.getState().upsert([]);
    expect(calls).toBe(1);
    expect(store.getState().units.get(uid(2))?.moving).toBe(false);
    expect(store.getState().units.get(uid(1))?.moving).toBe(true);
  });
});

it('popup-ийн текст HTML болж задрахгүй', () => {
  expect(escapeHtml('<img src=x onerror=alert(1)>')).toBe('&#60;img src=x onerror=alert(1)&#62;');
});
