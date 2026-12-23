import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getBilling, type Overview, perUnit, requestModule } from '@/billing/billing-api';
import { ITEMS } from '@/billing/module-text';
import { call, GeofencesError } from '@/geofences/geofence-api';

const item = (o: Partial<Overview['items'][number]>): Overview['items'][number] => ({
  item: 'unit',
  enabled: true,
  ends_on: null,
  price: { basis: 'unit', amount: 20_000 },
  next_price: null,
  quantity: 5,
  request: null,
  rejected: null,
  ...o,
});
const overview = (items: Overview['items']): Overview => ({ month: '2026-12', units: 5, total: 0, items });
const reply = (status: number, body: unknown) =>
  vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(Response.json(body, { status })));

describe('модуль, үнэ', () => {
  it('машин нэмэхэд өсөх дүн: асаалттай, машин тутмын үнэ л', () => {
    const items = [
      item({}),
      item({ item: 'alerts', price: { basis: 'unit', amount: 2_000 } }),
      item({ item: 'integration', price: { basis: 'tenant', amount: 100_000 } }),
      item({ item: 'delivery', enabled: false, price: { basis: 'unit', amount: 5_000 } }),
    ];
    expect(perUnit(overview(items))).toBe(22_000);
    expect(perUnit(overview([...items, item({ item: 'reports', price: null })]))).toBeNull();
  });
  it('харсан үнээ хамт илгээнэ', async () => {
    const f = reply(201, overview(ITEMS.map((i) => item({ item: i }))));
    const price = { basis: 'unit', amount: 2_000 } as const;
    await requestModule({ module: 'reports', action: 'enable', price }, f);
    expect(f.mock.calls[0]?.[0]).toBe('/api/v1/billing/module-requests');
    expect(JSON.parse(f.mock.calls[0]?.[1]?.body as string)).toEqual({ module: 'reports', action: 'enable', price });
    expect((await getBilling(f)).items).toHaveLength(6);
  });
  it('унтарсан модулийн 403-ыг эрхгүйгээс ялгана', async () => {
    const off = call('orders', {}, reply(403, { status: 403, code: 'module_not_enabled', detail: 'x' }));
    await expect(off).rejects.toEqual(new GeofencesError('Энэ модуль байгууллагад тань идэвхгүй байна', 403));
    await expect(call('orders', {}, reply(403, {}))).rejects.toThrow('эрх танд алга');
  });
});

describe('асаалттай модуль', () => {
  beforeEach(() => {
    vi.resetModules();
  });
  it('нэг л удаа асууна; алдвал дахин асууж болно', async () => {
    const { refreshModules } = await import('@/shell/modules-store');
    const bad = reply(500, {});
    await refreshModules(bad);
    await refreshModules(bad);
    expect(bad).toHaveBeenCalledTimes(2);
    const ok = reply(200, { modules: ['reports'] });
    await refreshModules(ok);
    await refreshModules(ok);
    expect(ok).toHaveBeenCalledTimes(1);
  });
});
