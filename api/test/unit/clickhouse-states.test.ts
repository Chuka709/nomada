import { describe, expect, it } from 'vitest';
import { rowToRaw } from '../../src/state/clickhouse-states';
import { toUnitState } from '../../src/state/unit-state';

const U = '019b76e9-ea43-79a3-b257-2cd6c128c5c7';
const NOW = Date.parse('2026-12-15T10:05:00Z');
const row = (over: Record<string, unknown> = {}) => ({
  id: U,
  lat: 47.9,
  lon: 106.9,
  speed_kmh: 42.5,
  course_deg: 90,
  altitude_m: 1350,
  satellites: 9,
  ignition: true,
  device_ms: Date.parse('2026-12-15T10:00:00Z'),
  server_ms: Date.parse('2026-12-15T10:00:01Z'),
  good: 3,
  seen_ms: Date.parse('2026-12-15T10:04:00Z'),
  nofix_from: 0,
  nofix_ms: 0,
  ...over,
});

describe('rowToRaw (ClickHouse → Valkey-ийн хэлбэр)', () => {
  it('toUnitState Valkey-ийнхтэй ижил UnitState гаргана', () => {
    const s = toUnitState(U, rowToRaw(row()), NOW);
    expect(s).toMatchObject({
      unit_id: U,
      device_time: '2026-12-15T10:00:00.000Z',
      server_time: '2026-12-15T10:00:01.000Z',
      position: { lat: 47.9, lon: 106.9, speed_kmh: 42.5, course_deg: 90, altitude_m: 1350, satellites: 9 },
      ignition: true,
      moving: true,
      connection: { status: 'online', last_message_at: '2026-12-15T10:04:00.000Z' },
    });
  });

  it('null талбарыг орхино; OK байршилгүй бол байршилгүй ч сүүлийн мессеж хэвээр', () => {
    const partial = toUnitState(U, rowToRaw(row({ speed_kmh: null, ignition: null, course_deg: null })), NOW);
    expect(partial.position).toMatchObject({ speed_kmh: null, course_deg: null });
    expect(partial.ignition).toBeNull();
    expect(partial.moving).toBe(false);

    const noPos = toUnitState(U, rowToRaw(row({ good: 0 })), NOW);
    expect(noPos.position).toBeNull();
    expect(noPos.connection.status).toBe('online');
  });

  it('GPS дохио алдсан', () => {
    const [nofix_from, nofix_ms] = [Date.parse('2026-12-15T10:00:10Z'), Date.parse('2026-12-15T10:06:00Z')];
    expect(toUnitState(U, rowToRaw(row({ nofix_from, nofix_ms })), NOW)).toMatchObject({ gps_lost: true, moving: false });
    expect(toUnitState(U, rowToRaw(row({ good: 0, nofix_from, nofix_ms })), NOW)).toMatchObject({ gps_lost: true, position: null });
    expect(toUnitState(U, rowToRaw(row()), NOW)).toMatchObject({ gps_lost: false, no_fix_since: null });
  });

  it('хуучин мессеж → offline', () => {
    const s = toUnitState(U, rowToRaw(row({ seen_ms: Date.parse('2026-12-15T09:00:00Z') })), NOW);
    expect(s.connection.status).toBe('offline');
    expect(s.moving).toBe(false);
  });
});
