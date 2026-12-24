import { describe, expect, it, vi } from 'vitest';
import { byDay, deviceText, listLogins, type LoginEntry, loginQuery, resultText } from '@/logins/logins-api';

let n = 0;
const entry = (at: string, p: Partial<LoginEntry> = {}): LoginEntry => ({
  id: String((n += 1)),
  at,
  user: { id: 'u', name: 'Болд', email: null, driver_id: null },
  failure: null,
  browser: 'Chrome',
  os: 'Windows',
  ip: '203.0.113.7',
  ...p,
});
const bad = { failure: 'credentials', browser: null, os: null };

describe('нэвтрэлтийн түүх', () => {
  it('шүүлт → асуулга', async () => {
    const now = Date.parse('2026-12-24T00:00:00Z');
    expect(loginQuery({ days: 7, who: '', result: '' }, null, now)).toBe('limit=100&from=2026-12-17T00%3A00%3A00.000Z');
    expect(
      Object.fromEntries(new URLSearchParams(loginQuery({ days: 90, who: 'x', result: 'failure' }, '1_a', now))),
    ).toMatchObject({ user_id: 'x', result: 'failure', after: '1_a' });
    const who = (w: string) =>
      [...new URLSearchParams(loginQuery({ days: 7, who: w, result: '' }, null, now))].slice(2);
    expect(who('kind:driver')).toEqual([['kind', 'driver']]);
    expect(who('driver:d1')).toEqual([['driver_id', 'd1']]);
    const f = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ data: [entry('2026-12-24T00:00:00Z')], next_cursor: null })),
    );
    expect((await listLogins({ days: 7, who: '', result: '' }, null, f)).data).toHaveLength(1);
    expect(f.mock.calls[0]?.[0]).toMatch(/^\/api\/v1\/login-events\?limit=100&/);
  });

  it('үр дүн, төхөөрөмж; танихгүй шалтгаан ч гарна', () => {
    expect(resultText(entry(''))).toBe('Нэвтэрсэн');
    expect(resultText(entry('', bad))).toBe('Нууц үг эсвэл код буруу');
    expect(resultText(entry('', { ...bad, user: { id: 'd', name: 'Дорж', email: null, driver_id: 'd1' } }))).toBe(
      'PIN буруу',
    );
    expect(resultText(entry('', { failure: 'something_new' }))).toBe('Нэвтэрч чадаагүй');
    expect(deviceText(entry(''))).toBe('Chrome, Windows');
    expect(deviceText(entry('', { browser: null, os: null }))).toBeNull();
    expect(deviceText(entry('', bad))).toBeNull();
  });

  it('дараалсан ижил бүтэлгүй оролдлого нэг мөр; өдөр, хүн, IP солигдвол тусдаа', () => {
    const days = byDay(
      [
        entry('2026-12-24T02:10:00Z'),
        entry('2026-12-24T02:09:00Z', bad),
        entry('2026-12-24T02:08:00Z', bad),
        entry('2026-12-24T02:05:00Z', bad),
        entry('2026-12-24T02:04:00Z', { ...bad, ip: '198.51.100.1' }),
        entry('2026-12-24T02:03:00Z', {
          ...bad,
          ip: '198.51.100.1',
          user: { id: 'v', name: 'Дорж', email: null, driver_id: null },
        }),
        entry('2026-12-23T15:59:00Z', {
          ...bad,
          ip: '198.51.100.1',
          user: { id: 'v', name: 'Дорж', email: null, driver_id: null },
        }),
        entry('2026-12-23T15:58:00Z'),
        entry('2026-12-23T15:57:00Z'),
      ],
      'Asia/Ulaanbaatar',
    );
    expect(days.map((d) => [d.day, d.attempts.map((a) => [a.time, a.since, a.count])])).toEqual([
      [
        '2026-12-24',
        [
          ['10:10', '10:10', 1],
          ['10:09', '10:05', 3],
          ['10:04', '10:04', 1],
          ['10:03', '10:03', 1],
        ],
      ],
      [
        '2026-12-23',
        [
          ['23:59', '23:59', 1],
          ['23:58', '23:58', 1],
          ['23:57', '23:57', 1],
        ],
      ],
    ]);
  });
});
