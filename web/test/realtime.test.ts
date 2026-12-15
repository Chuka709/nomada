import { describe, expect, it } from 'vitest';
import { PositionBuffer } from '@/realtime/position-buffer';
import { parsePublication } from '@/realtime/positions';
import { fetchRealtimeToken, RealtimeForbiddenError } from '@/realtime/realtime-token';
import { AuthRequiredError } from '@/units/load-states';
import { createUnitsStore } from '@/units/units-store';

const U1 = '019b76e9-ea43-79a3-b257-2cd6c128c5c7';
const U2 = '019b76e9-ea43-79a3-b257-2cd6c128c5c8';
const pos = (unit: string, t: string, over: Record<string, unknown> = {}) => ({
  unit_id: unit,
  lat: 47.9,
  lon: 106.9,
  speed_kmh: 40,
  course_deg: 359.6,
  device_time: t,
  server_time: t,
  ...over,
});

describe('parsePublication', () => {
  it('CentrifugoSink-ийн хэлбэр → online UnitState; буруу цэгийг алгасна', () => {
    const r = parsePublication({
      positions: [
        pos(U1, '2026-12-15T10:00:00Z'),
        pos(U2, '2026-12-15T10:00:00Z', { speed_kmh: 1 }),
        pos('nope', '2026-12-15T10:00:00Z'),
        pos(U1, 'not a time'),
      ],
    });
    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({ unit_id: U1, moving: true, connection: { status: 'online' } });
    expect(r[0]?.position?.course_deg).toBe(0);
    expect(r[1]?.moving).toBe(false);
  });

  it('хэлбэр буруу мессеж → хоосон', () => {
    expect(parsePublication(null)).toEqual([]);
    expect(parsePublication({ positions: 'x' })).toEqual([]);
  });
});

describe('PositionBuffer', () => {
  it('машин бүрийн хамгийн шинэ цэг, drain хийсний дараа хоосон', () => {
    const b = new PositionBuffer();
    b.add(parsePublication({ positions: [pos(U1, '2026-12-15T10:00:05Z'), pos(U2, '2026-12-15T10:00:00Z')] }));
    b.add(parsePublication({ positions: [pos(U1, '2026-12-15T10:00:01Z', { lat: 1 })] }));
    const out = b.drain();
    expect(out).toHaveLength(2);
    expect(out.find((s) => s.unit_id === U1)?.position?.lat).toBe(47.9);
    expect(b.size).toBe(0);
    expect(b.drain()).toEqual([]);
  });
});

describe('store.upsert', () => {
  it('хуучин цэгийг үл тооно, өөрчлөлтгүй бол мэдэгдэхгүй', () => {
    const store = createUnitsStore();
    store.getState().upsert(parsePublication({ positions: [pos(U1, '2026-12-15T10:00:05Z')] }));
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    store.getState().upsert(parsePublication({ positions: [pos(U1, '2026-12-15T10:00:01Z', { lat: 1 })] }));
    expect(calls).toBe(0);
    expect(store.getState().units.get(U1)?.position?.lat).toBe(47.9);
    store.getState().upsert(parsePublication({ positions: [pos(U1, '2026-12-15T10:00:09Z', { lat: 2 })] }));
    expect(calls).toBe(1);
    expect(store.getState().units.get(U1)?.position?.lat).toBe(2);
  });
});

describe('fetchRealtimeToken', () => {
  const respond =
    (status: number, body: unknown = {}): typeof fetch =>
    () =>
      Promise.resolve(Response.json(body, { status }));

  it('POST, хариуг шалгана', async () => {
    let method = '';
    const ok: typeof fetch = (_u, init) => {
      method = init?.method ?? '';
      return Promise.resolve(Response.json({ token: 't', url: 'ws://localhost:8000/connection/websocket', channels: ['units:x'] }));
    };
    await expect(fetchRealtimeToken(ok)).resolves.toMatchObject({ token: 't' });
    expect(method).toBe('POST');
  });

  it('401 → нэвтрэх, 403 → эрхгүй, хэлбэр буруу → алдаа', async () => {
    await expect(fetchRealtimeToken(respond(401))).rejects.toBeInstanceOf(AuthRequiredError);
    await expect(fetchRealtimeToken(respond(403))).rejects.toBeInstanceOf(RealtimeForbiddenError);
    await expect(fetchRealtimeToken(respond(200, { token: 't', url: 'http://x', channels: [] }))).rejects.toThrow(/хэлбэр/);
  });
});
