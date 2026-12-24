import { describe, expect, it, vi } from 'vitest';
import {
  lastText,
  loadSilent,
  longerThan,
  ofKind,
  searchSilent,
  silenceRules,
  silentDays,
  toSilent,
} from '../src/units/silent-api';

const A = '019b0000-0000-7000-8000-00000000000a';
const B = '019b0000-0000-7000-8000-00000000000b';
const C = '019b0000-0000-7000-8000-00000000000c';
const NOW = Date.parse('2026-12-24T00:00:00Z');
const ago = (days: number): string => new Date(NOW - days * 86_400_000).toISOString();
const state = (id: string, days: number, speed: number | null | undefined, never = false) => ({
  unit_id: id,
  device_time: null,
  position: speed === undefined ? null : { lat: 47.9, lon: 106.9, speed_kmh: speed, course_deg: null },
  moving: false,
  connection: never
    ? { status: 'never_connected' as const, last_message_at: null }
    : { status: 'offline' as const, last_message_at: ago(days) },
  silent_since: ago(days),
});
const records = [
  { id: A, name: 'Ачаа 1', plate_number: '1234 УБА' },
  { id: B, name: 'Ачаа 2', plate_number: null },
];
const urlOf = (input: RequestInfo | URL): string => (input instanceof Request ? input.url : input.toString());
const reply = (body: unknown, headers: Record<string, string> = {}): Response => Response.json(body, { headers });

describe('чимээгүй машинууд', () => {
  it('хамгийн удаан чимээгүй нь эхэнд, бүртгэлгүй машиныг хасна', () => {
    const list = toSilent(records, [state(A, 2, 0), state(B, 9, 62), state(C, 40, 0)]);
    expect(list.map((u) => u.row.rec.id)).toEqual([B, A]);
    expect(list.map((u) => silentDays(u, NOW))).toEqual([9, 2]);
  });

  it('хоногоор ба хайлтаар шүүнэ (дугаарыг зайгүй ч олно)', () => {
    const list = toSilent(records, [state(A, 2, 0), state(B, 9, 62)]);
    expect(longerThan(list, 1, NOW)).toHaveLength(2);
    expect(longerThan(list, 3, NOW).map((u) => u.row.rec.id)).toEqual([B]);
    expect(longerThan(list, 30, NOW)).toEqual([]);
    expect(searchSilent(list, '1234уба').map((u) => u.row.rec.id)).toEqual([A]);
  });

  it('огт холбогдоогүй нь тасарсны дараа, тусад нь шүүгдэнэ', () => {
    const list = toSilent(records, [state(A, 90, undefined, true), state(B, 2, 0)]);
    expect(list.map((u) => u.row.rec.id)).toEqual([B, A]);
    expect(ofKind(list, 'lost').map((u) => u.row.rec.id)).toEqual([B]);
    expect(ofKind(list, 'never').map((u) => u.row.rec.id)).toEqual([A]);
  });

  it('тасрах үеийн байдал', () => {
    const text = (s: ReturnType<typeof state>) => toSilent(records, [s]).map(lastText)[0];
    expect(text(state(A, 2, 61.6))).toBe('62 км/ц явж байсан');
    expect(text(state(A, 2, 1))).toBe('Зогсож байсан');
    expect(text(state(A, 2, null))).toBe('Хурд тодорхойгүй');
    expect(text(state(A, 2, undefined))).toBe('Байршил ирээгүй');
    expect(text(state(A, 2, undefined, true))).toBe('—');
  });

  it('бүх хуудсыг хоосон байсан ч дуустал татаж, нөөц эх сурвалжийг мэдээлнэ', async () => {
    const urls: string[] = [];
    const fetchFn = vi.fn((input: RequestInfo | URL) => {
      const url = urlOf(input);
      urls.push(url);
      if (url.startsWith('/api/v1/units?')) return Promise.resolve(reply({ data: records, next_cursor: null }));
      return Promise.resolve(
        url.includes('after=')
          ? reply({ data: [state(A, 2, 0), { unit_id: 'x' }], next_cursor: null }, { 'x-state-source': 'clickhouse' })
          : reply({ data: [], next_cursor: 'c1' }),
      );
    }) as unknown as typeof fetch;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const got = await loadSilent(fetchFn);
    expect(got.degraded).toBe(true);
    expect(got.units.map((u) => u.row.rec.id)).toEqual([A]);
    expect(errors).toHaveBeenCalledOnce();
    errors.mockRestore();
    expect(urls.filter((u) => u.includes('states/inactive'))).toHaveLength(2);
    expect(urls.some((u) => u.includes('inactive_days=1&'))).toBe(true);
  });

  it('эрхгүй бол 403 алдаа', async () => {
    const fetchFn = ((input: RequestInfo | URL) =>
      Promise.resolve(
        urlOf(input).includes('inactive')
          ? new Response('{}', { status: 403 })
          : reply({ data: [], next_cursor: null }),
      )) as typeof fetch;
    await expect(loadSilent(fetchFn)).rejects.toMatchObject({ status: 403 });
  });

  it('асаалттай «Холболт тасрах» дүрмийг л олно; эрхгүй бол null', async () => {
    const rule = (id: string, enabled: boolean, condition: object) => ({
      id,
      name: id,
      severity: 'warning',
      enabled,
      version: 1,
      can_edit: true,
      match: 'all',
      conditions: [condition],
      scope: { all: true, unit_ids: [], group_ids: [] },
      schedule: null,
      min_duration_s: 0,
      cooldown_s: 0,
    });
    const offline = { type: 'offline', moving_min: 10, stopped_min: 1440 };
    const data = [rule('a', true, offline), rule('b', false, offline), rule('c', true, { type: 'sos' })];
    expect((await silenceRules(() => Promise.resolve(reply({ data }))))?.map((r) => r.id)).toEqual(['a']);
    expect(await silenceRules(() => Promise.resolve(new Response('{}', { status: 403 })))).toBeNull();
  });
});
