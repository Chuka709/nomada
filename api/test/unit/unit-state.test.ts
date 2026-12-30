import { describe, expect, it } from 'vitest';
import { GPS_LOST_MS, MOVING_SPEED_KMH, ONLINE_WINDOW_MS, toUnitState } from '../../src/state/unit-state';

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
      no_fix_since: null,
      gps_lost: false,
      address: null,
      connection: { status: 'online', last_message_at: new Date(NOW - 30_000).toISOString() },
      driver_id: null,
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

  it('GPS дохио алдсан: 5 минутаас удаан дохиогүй бичлэг ирсээр байвал', () => {
    const at = Date.parse((JSON.parse(pos()) as { device_time: string }).device_time);
    const state = (from: number, last: number, p: string | null = pos({ speed_kmh: 60 })) =>
      toUnitState(ID, { pos: p, seenMs: String(NOW - 1_000), noFixFrom: String(at + from), noFixMs: String(at + last) }, NOW);
    expect(state(1_000, GPS_LOST_MS)).toMatchObject({ gps_lost: false, moving: true, no_fix_since: new Date(at + 1_000).toISOString() });
    expect(state(1_000, GPS_LOST_MS + 1_000)).toMatchObject({ gps_lost: true, moving: false });
    // Удаан унтсан төхөөрөмжийн ганц дохиогүй бичлэг.
    expect(state(36_000_000, 36_000_000).gps_lost).toBe(false);
    // Байршил нь сэргэсэн ч хуучин хувилбарын stream арилгаагүй.
    expect(state(-GPS_LOST_MS * 2, -1)).toMatchObject({ gps_lost: false, no_fix_since: null, moving: true });
    expect(state(-GPS_LOST_MS * 2, GPS_LOST_MS).gps_lost).toBe(false);
    // Анхнаасаа байршилгүй.
    expect(state(0, GPS_LOST_MS, null)).toMatchObject({ gps_lost: true, position: null });
    expect(toUnitState(ID, { pos: pos(), seenMs: null }, NOW)).toMatchObject({ gps_lost: false, no_fix_since: null });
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
