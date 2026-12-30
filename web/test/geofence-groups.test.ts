import { describe, expect, it, vi } from 'vitest';
import { ALL, groupCounts, inGroup, NONE, saveGeofenceGroup, validFilter } from '@/geofences/geofence-groups-api';

const ids = (n: number, from = 0): string[] => Array.from({ length: n }, (_, i) => `g${String(from + i)}`);

function server() {
  const calls: { method: string; path: string; body: Record<string, unknown> }[] = [];
  const fetchFn = vi.fn((path: string, init: RequestInit) => {
    calls.push({ method: init.method ?? '', path, body: JSON.parse(init.body as string) as Record<string, unknown> });
    return Promise.resolve(new Response(JSON.stringify({ id: 'new', name: 'X' }), { status: 200 }));
  });
  return { calls, fetchFn: fetchFn as unknown as typeof fetch };
}

describe('saveGeofenceGroup', () => {
  it('шинэ бүлэг: нэг хүсэлт', async () => {
    const { calls, fetchFn } = server();
    await saveGeofenceGroup(null, { name: 'X', add: ['a'], remove: [] }, fetchFn);
    expect(calls).toEqual([
      { method: 'POST', path: '/api/v1/geofence-groups', body: { name: 'X', geofence_ids: ['a'] } },
    ]);
  });
  it('олон геозон: 5000-аар хэсэглэж, шинэ бүлгийн id руу үргэлжлүүлнэ, нэг ч id алдахгүй', async () => {
    const { calls, fetchFn } = server();
    await saveGeofenceGroup(null, { name: 'X', add: ids(9000), remove: [] }, fetchFn);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/v1/geofence-groups',
      'PATCH /api/v1/geofence-groups/new',
    ]);
    expect([...(calls[0]?.body.geofence_ids as string[]), ...(calls[1]?.body.add as string[])]).toEqual(ids(9000));
  });
  it('шинэ бүлэг дундаа тасарвал хагас бүлгийг буцааж устгана', async () => {
    const methods: string[] = [];
    const fetchFn = vi.fn((_: string, init: RequestInit) => {
      methods.push(init.method ?? '');
      return Promise.resolve(
        init.method === 'DELETE'
          ? new Response(null, { status: 204 })
          : new Response(JSON.stringify({ id: 'new', name: 'X' }), { status: init.method === 'PATCH' ? 503 : 201 }),
      );
    });
    const run = saveGeofenceGroup(null, { name: 'X', add: ids(6000), remove: [] }, fetchFn as unknown as typeof fetch);
    await expect(run).rejects.toThrow('Дахин оролдоно уу');
    expect(methods).toEqual(['POST', 'PATCH', 'DELETE']);
  });
  it('засах: нэр, нэмэх нэг хүсэлтэд, хасах тусдаа', async () => {
    const { calls, fetchFn } = server();
    await saveGeofenceGroup('new', { name: 'Y', add: ['a'], remove: ['b'] }, fetchFn);
    expect(calls.map((c) => c.body)).toEqual([{ name: 'Y', add: ['a'] }, { remove: ['b'] }]);
  });
});

describe('шүүлтүүр', () => {
  it('inGroup: бүгд, бүлэггүй, бүлэг; groups ирээгүй бол бүлэггүй', () => {
    expect([inGroup(['a'], ALL), inGroup(['a'], 'a'), inGroup(['a'], 'b'), inGroup(['a'], NONE)]).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect([inGroup([], NONE), inGroup(undefined, NONE), inGroup(undefined, 'a')]).toEqual([true, true, false]);
  });
  it('validFilter: устсан бүлэг, хоосон сонголт → бүгд', () => {
    const groups = [{ id: 'a', name: 'A' }];
    expect(['a', NONE, 'gone', ''].map((f) => validFilter(f, groups))).toEqual(['a', NONE, ALL, ALL]);
  });
  it('groupCounts: олон бүлэгт орсон геозон бүрд нь тоологдоно', () => {
    const n = groupCounts([{ groups: ['a', 'b'] }, { groups: ['a'] }, { groups: [] }, {}]);
    expect([n.get('a'), n.get('b'), n.get(NONE)]).toEqual([2, 1, 2]);
  });
});
