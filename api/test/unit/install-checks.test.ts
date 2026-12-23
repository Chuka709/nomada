// Суурилуулалтын шалгалтын дүгнэлт (ADR-0023 §4).
import { describe, expect, it } from 'vitest';
import { type Signals, SILENT_MS, toChecks } from '../../src/install/checks';

const NOW = Date.parse('2026-12-23T04:00:00Z');
const SINCE = NOW - 60 * 60_000;
const none: Signals = { n: 0, first: 0, last: 0, fixes: 0, lat: 0, lon: 0, fix_at: 0, sats: 0, ign_on: 0, ign_off: 0, ign: null, pwr_n: 0, volts: null };
const heard = (ago: number, over: Partial<Signals> = {}): Signals => ({ ...none, n: 5, first: NOW - ago, last: NOW, ...over });
const run = (s: Signals, wired = true) => toChecks(s, { since: SINCE, wired, now: NOW });
const states = (s: Signals, wired = true) => {
  const c = run(s, wired);
  return [c.connection.status, c.gps.status, c.ignition.status, c.power.status, c.complete];
};
const fix = { fixes: 2, lat: 47.9, lon: 106.9, fix_at: NOW - 1000 };

describe('toChecks', () => {
  it('сонсоогүй үед юуг ч «илгээдэггүй» гэхгүй', () => {
    expect(states(none)).toEqual(['waiting', 'waiting', 'waiting', 'waiting', false]);
    expect(run(none)).toMatchObject({ connection: { last_at: null }, gps: { position: null, satellites: null } });
  });

  it('сонссоноос 10 минутын дараа л «илгээдэггүй»', () => {
    expect(states(heard(SILENT_MS - 1))).toEqual(['ok', 'waiting', 'waiting', 'waiting', false]);
    expect(states(heard(SILENT_MS))).toEqual(['ok', 'not_sent', 'not_sent', 'not_sent', false]);
  });

  it('асаалт хоёр утгаа үзүүлж байж болно; нэг нь л ирвэл хүлээсээр', () => {
    expect(states(heard(SILENT_MS * 6, { ...fix, ign_on: 9, ign: true }))).toEqual(['ok', 'ok', 'waiting', 'not_sent', false]);
    const both = heard(1000, { ...fix, ign_on: 1, ign_off: 1, ign: false });
    expect(states(both)).toEqual(['ok', 'ok', 'ok', 'waiting', true]);
    expect(run(both).ignition).toMatchObject({ seen_on: true, seen_off: true, now: false });
  });

  it('утас холбоогүй гэж баталсан, эсвэл илгээдэггүй бол бүрэн', () => {
    expect(states(heard(1000, { ...fix, ign_on: 9, ign: true }), false)).toEqual(['ok', 'ok', 'not_wired', 'waiting', true]);
    expect(run(heard(SILENT_MS, fix)).complete).toBe(true);
  });

  it('дагуул 0 — мэдэгдэхгүй; хүчдэл 0 — утга', () => {
    const c = run(heard(1000, { ...fix, sats: 0, pwr_n: 1, volts: 0 }));
    expect(c.gps.satellites).toBeNull();
    expect(c.power).toEqual({ status: 'ok', volts: 0 });
    expect(run(heard(1000, { pwr_n: 3, volts: 28.4567 })).power.volts).toBe(28.5);
  });
});
