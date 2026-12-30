import { describe, expect, it, vi } from 'vitest';
import { connectRealtime, type RealtimeStatus } from '@/realtime/connect';
import { PositionBuffer } from '@/realtime/position-buffer';
import { parseNoFix, parsePublication } from '@/realtime/positions';
import { fetchRealtimeToken, RealtimeForbiddenError } from '@/realtime/realtime-token';
import { AuthRequiredError } from '@/units/load-states';
import { statusOf } from '@/units/unit-state';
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

describe('store.expire', () => {
  const T0 = Date.parse('2026-12-15T10:00:00Z');
  const MIN = 60_000;

  it('сүүлийн мессежээс 15 мин хэтэрвэл offline (server_time-аар), өөрчлөлтгүй бол мэдэгдэхгүй', () => {
    const store = createUnitsStore();
    // U1: хар хайрцгийн хуучин цэг, гэхдээ одоо ирсэн → server_time-аар онлайн хэвээр.
    store.getState().upsert(
      parsePublication({
        positions: [
          pos(U1, '2026-12-15T08:00:00Z', { server_time: '2026-12-15T10:00:00Z' }),
          pos(U2, '2026-12-15T09:50:00Z', { server_time: '2026-12-15T09:50:00Z' }),
        ],
      }),
    );
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });

    store.getState().expire(T0 + 4 * MIN);
    expect(calls).toBe(0);

    store.getState().expire(T0 + 6 * MIN);
    expect(calls).toBe(1);
    const u2 = store.getState().units.get(U2);
    expect(u2 && statusOf(u2)).toBe('offline');
    expect(u2?.moving).toBe(false);
    const u1 = store.getState().units.get(U1);
    expect(u1 && statusOf(u1)).toBe('moving');

    store.getState().expire(T0 + 6 * MIN);
    expect(calls).toBe(1);

    // Дахин мессеж ирвэл онлайн болно.
    store
      .getState()
      .upsert(
        parsePublication({ positions: [pos(U2, '2026-12-15T10:06:00Z', { server_time: '2026-12-15T10:06:00Z' })] }),
      );
    const back = store.getState().units.get(U2);
    expect(back && statusOf(back)).toBe('moving');
  });

  it('төхөөрөмжийн цаг хойшилсон шинэ мессеж: байршил хэвээр, гэхдээ онлайн хэвээр', () => {
    const store = createUnitsStore();
    store
      .getState()
      .upsert(
        parsePublication({ positions: [pos(U1, '2026-12-15T10:00:00Z', { server_time: '2026-12-15T10:00:00Z' })] }),
      );
    store.getState().upsert(
      parsePublication({
        positions: [pos(U1, '2026-12-15T09:00:00Z', { server_time: '2026-12-15T10:20:00Z', lat: 1 })],
      }),
    );
    store.getState().expire(T0 + 25 * MIN);
    const u1 = store.getState().units.get(U1);
    expect(u1?.position?.lat).toBe(47.9);
    expect(u1 && statusOf(u1)).toBe('moving');
    // Давтагдсан (server_time ижил) мессеж юу ч өөрчлөхгүй.
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    store
      .getState()
      .upsert(
        parsePublication({ positions: [pos(U1, '2026-12-15T09:00:00Z', { server_time: '2026-12-15T10:20:00Z' })] }),
      );
    expect(calls).toBe(0);
  });

  it('GPS дохио алдах: 5 минут үргэлжилбэл «GPS-гүй», байршил нь хэвээр; байршил ирэхэд сэргэнэ', () => {
    const store = createUnitsStore();
    const status = () => {
      const u = store.getState().units.get(U1);
      return u && statusOf(u);
    };
    const lost = (time: string) =>
      parseNoFix({ positions: [], no_fix: [{ unit_id: U1, device_time: time, server_time: time }, { unit_id: 'x' }] });
    store.getState().upsert(parsePublication({ positions: [pos(U1, '2026-12-15T10:00:00Z')] }));
    store.getState().noFix(lost('2026-12-15T09:59:00Z'));
    expect(store.getState().units.get(U1)?.no_fix_since).toBeUndefined();
    store.getState().noFix(lost('2026-12-15T10:01:00Z'));
    expect(status()).toBe('moving');
    store.getState().noFix(lost('2026-12-15T10:06:00Z'));
    expect(status()).toBe('no_gps');
    expect(store.getState().units.get(U1)).toMatchObject({
      position: { lat: 47.9 },
      no_fix_since: '2026-12-15T10:01:00Z',
      connection: { status: 'online', last_message_at: '2026-12-15T10:06:00Z' },
    });
    // Дохио алдахаас өмнөх цэг хоцорч ирэв.
    store.getState().upsert(parsePublication({ positions: [pos(U1, '2026-12-15T10:00:30Z')] }));
    expect(status()).toBe('no_gps');
    expect(store.getState().units.get(U1)?.device_time).toBe('2026-12-15T10:00:30Z');
    // Мэдээлэл огт ирэхээ больвол «холболтгүй» нь илүү чухал.
    store.getState().expire(Date.parse('2026-12-15T10:30:00Z'));
    expect(status()).toBe('offline');
    store.getState().upsert(parsePublication({ positions: [pos(U1, '2026-12-15T10:31:00Z')] }));
    expect(status()).toBe('moving');
    expect(parseNoFix({ positions: [] })).toEqual([]);
    expect(parseNoFix(null)).toEqual([]);
  });

  it('суулттай: зогссон, асаалттай; асаалтын утасгүй машинд хэзээ ч биш', () => {
    const store = createUnitsStore();
    const status = (id: string) => {
      const u = store.getState().units.get(id);
      return u && statusOf(u);
    };
    const idle = { speed_kmh: 0, ignition: true };
    store.getState().upsert(
      parsePublication({
        positions: [pos(U1, '2026-12-15T10:00:00Z', idle), pos(U2, '2026-12-15T10:00:00Z', idle)],
      }),
    );
    expect([status(U1), status(U2)]).toEqual(['idle', 'idle']);
    store.getState().setInfo([{ id: U2, name: 'Утасгүй', ignition_sensor: 'none' }]);
    expect([status(U1), status(U2)]).toEqual(['idle', 'stopped']);
    store.getState().upsert(parsePublication({ positions: [pos(U2, '2026-12-15T10:01:00Z', idle)] }));
    expect(status(U2)).toBe('stopped');
    store
      .getState()
      .upsert(parsePublication({ positions: [pos(U1, '2026-12-15T10:01:00Z', { speed_kmh: 0, ignition: false })] }));
    expect(status(U1)).toBe('stopped');
  });

  it('server_time-гүй бол хүлээж авсан цаг, API-ийн last_message_at-гүй бол device_time', () => {
    const [p] = parsePublication({ positions: [{ ...pos(U1, '2026-12-15T08:00:00Z'), server_time: undefined }] }, T0);
    expect(p?.connection.last_message_at).toBe(new Date(T0).toISOString());
    const store = createUnitsStore();
    store.getState().replaceAll([
      {
        unit_id: U2,
        device_time: '2026-12-15T09:40:00Z',
        position: { lat: 47.9, lon: 106.9, speed_kmh: 0, course_deg: null },
        moving: false,
        connection: { status: 'online' },
      },
    ]);
    store.getState().expire(T0);
    const u2 = store.getState().units.get(U2);
    expect(u2 && statusOf(u2)).toBe('offline');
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
      return Promise.resolve(
        Response.json({ token: 't', url: 'ws://localhost:8000/connection/websocket', channels: ['units:x'] }),
      );
    };
    await expect(fetchRealtimeToken(ok)).resolves.toMatchObject({ token: 't' });
    expect(method).toBe('POST');
  });

  it('401 → нэвтрэх, 403 → эрхгүй, хэлбэр буруу → алдаа', async () => {
    await expect(fetchRealtimeToken(respond(401))).rejects.toBeInstanceOf(AuthRequiredError);
    await expect(fetchRealtimeToken(respond(403))).rejects.toBeInstanceOf(RealtimeForbiddenError);
    await expect(fetchRealtimeToken(respond(200, { token: 't', url: 'http://x', channels: [] }))).rejects.toThrow(
      /хэлбэр/,
    );
  });
});

it('Centrifugo унтарсан үед анх холбогдоход «дахин холбогдож байна» болж, polling эхлэх боломжтой', async () => {
  const token = { token: 'x', url: 'ws://127.0.0.1:9/connection/websocket', channels: [] };
  vi.stubGlobal('fetch', () => Promise.resolve(Response.json(token)));
  vi.stubGlobal(
    'WebSocket',
    class {
      onclose: ((e: { code: number; reason: string }) => void) | null = null;
      constructor() {
        setTimeout(() => this.onclose?.({ code: 1006, reason: '' }), 0);
      }
      close(): void {
        // хаагдсан
      }
    },
  );
  try {
    const seen: RealtimeStatus[] = [];
    const stop = await connectRealtime(createUnitsStore(), (s) => seen.push(s), vi.fn());
    await vi.waitFor(() => {
      expect(seen).toContain('reconnecting');
    });
    stop();
    expect(seen[0]).toBe('connecting');
  } finally {
    vi.unstubAllGlobals();
  }
});
