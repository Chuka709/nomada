import { describe, expect, it, vi } from 'vitest';
import { byUnit, findPresence, type Visit } from '@/presence/presence-api';

const visit = (unit_id: string, last_seen_at: string): Visit => ({
  unit_id,
  arrived_at: null,
  last_seen_at,
  passing: false,
  closest_m: 3,
});

describe('энд хэн байсан бэ', () => {
  it('машинаар бүлэглэж, эхэлж ирсэн дараалал хэвээр', () => {
    const list = [visit('b', '1'), visit('a', '2'), visit('b', '3')];
    expect(byUnit(list)).toEqual([
      ['b', [list[0], list[2]]],
      ['a', [list[1]]],
    ]);
  });

  it('байршлыг URL-д бичихгүй', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ data: [visit('a', '2')], truncated: false })));
    const q = { lat: 47.91, lon: 106.92, radius: 100, from: new Date(0), to: new Date(60_000) };
    expect((await findPresence(q, fetchFn)).data).toHaveLength(1);
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe('/api/v1/presence');
    expect(JSON.parse(init?.body as string)).toEqual({
      lat: 47.91,
      lon: 106.92,
      radius_m: 100,
      from: '1970-01-01T00:00:00.000Z',
      to: '1970-01-01T00:01:00.000Z',
    });
  });
});
