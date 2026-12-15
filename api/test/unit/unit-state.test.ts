import { describe, expect, it } from 'vitest';
import { MOVING_SPEED_KMH, ONLINE_WINDOW_MS, toUnitState } from '../../src/state/unit-state';

const ID = '019b76e9-ea41-74bb-ab30-e1975b66c464';
const NOW = Date.parse('2026-12-15T08:00:00Z');
// stream/…/ValkeySink.positionNode-ийн гаргадаг хэлбэр.
const pos = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    lat: 47.9184,
    lon: 106.9177,
    speed_kmh: 42.5,
    course_deg: 359.6,
    altitude_m: 1350,
    satellites: 11,
    ignition: true,
    device_time: '2026-12-15T07:59:30Z',
    server_time: '2026-12-15T07:59:31.250Z',
    protocol: 'teltonika',
    ...over,
  });

describe('toUnitState', () => {
  it('Valkey-ийн pos → OpenAPI UnitState', () => {
    const s = toUnitState(ID, { pos: pos(), seenMs: String(NOW - 30_000) }, NOW);
    expect(s).toEqual({
      unit_id: ID,
      device_time: '2026-12-15T07:59:30.000Z',
      server_time: '2026-12-15T07:59:31.250Z',
      position: {
        lat: 47.9184,
        lon: 106.9177,
        altitude_m: 1350,
        speed_kmh: 42.5,
        course_deg: 0,
        satellites: 11,
        hdop: null,
        valid: true,
      },
      ignition: true,
      moving: true,
      address: null,
      connection: { status: 'online', last_message_at: new Date(NOW - 30_000).toISOString() },
      driver_id: null,
      sensors: {},
    });
  });

  it('холболтын төлөв: online / offline / never_connected', () => {
    expect(toUnitState(ID, { pos: null, seenMs: String(NOW - ONLINE_WINDOW_MS) }, NOW).connection.status).toBe(
      'online',
    );
    expect(toUnitState(ID, { pos: null, seenMs: String(NOW - ONLINE_WINDOW_MS - 1) }, NOW).connection.status).toBe(
      'offline',
    );
    const never = toUnitState(ID, { pos: null, seenMs: null }, NOW);
    expect(never.connection).toEqual({ status: 'never_connected', last_message_at: null });
    expect(never.position).toBeNull();
    expect(never.moving).toBe(false);
  });

  it('хөдөлгөөн: хурдны босго, хурдгүй бол зогссон', () => {
    const fresh = String(NOW - 1_000);
    expect(toUnitState(ID, { pos: pos({ speed_kmh: MOVING_SPEED_KMH }), seenMs: fresh }, NOW).moving).toBe(true);
    expect(toUnitState(ID, { pos: pos({ speed_kmh: MOVING_SPEED_KMH - 0.1 }), seenMs: fresh }, NOW).moving).toBe(false);
    // Хурдтайгаа тасарсан машин «явж байна» гэж харагдахгүй.
    const stale = String(NOW - ONLINE_WINDOW_MS - 1);
    expect(toUnitState(ID, { pos: pos({ speed_kmh: 60 }), seenMs: stale }, NOW).moving).toBe(false);
    expect(toUnitState(ID, { pos: pos({ speed_kmh: undefined }), seenMs: null }, NOW).position?.speed_kmh).toBeNull();
  });

  it('эвдэрсэн эсвэл таарахгүй өгөгдөл → байршилгүй (500 биш)', () => {
    for (const bad of ['{', 'null', '[]', pos({ lat: 91 }), pos({ lat: '47' }), pos({ device_time: 'x' })]) {
      expect(toUnitState(ID, { pos: bad, seenMs: 'abc' }, NOW)).toMatchObject({
        position: null,
        device_time: null,
        connection: { status: 'never_connected' },
      });
    }
  });
});
