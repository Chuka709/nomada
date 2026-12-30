import { describe, expect, it, vi } from 'vitest';
import { type DeviceModel, setupState, sortedParams, sourceHost, stepLabel } from '@/devices/models';
import { cleanQuery, searchDevices, unitNote } from '@/devices/search';

describe('төхөөрөмж хайх', () => {
  it('зай, зураасыг тооцохгүй', () => {
    expect(cleanQuery('+976 (99) 11-2233')).toBe('97699112233');
  });

  it('дугаар URL-д орохгүй', async () => {
    const fetchFn = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ items: [], truncated: false })));
    await searchDevices('867000099987654', fetchFn);
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe('/api/v1/devices/search');
    expect(init).toMatchObject({ method: 'POST', body: '{"query":"867000099987654"}' });
  });

  it('сервер хүрэхгүй бол «хийгдсэн эсэхийг шалга» гэхгүй', async () => {
    const down = () => Promise.resolve(new Response(null, { status: 502 }));
    await expect(searchDevices('1234', down)).rejects.toThrow('Сервер хариу өгсөнгүй');
    await expect(searchDevices('1234', () => Promise.reject(new Error('net')))).rejects.toThrow(
      'Сервер хариу өгсөнгүй',
    );
  });

  it('өгөгдөл яагаад ирэхгүй байгааг хэлнэ', () => {
    const d = { unit_status: 'active', removed_at: null, tenant_status: 'active' };
    expect(unitNote(d)).toBeNull();
    expect(unitNote({ ...d, tenant_status: 'suspended' })).toContain('Гэрээ зогссон');
    expect(unitNote({ ...d, unit_status: 'inactive' })).toContain('идэвхгүй');
    expect(unitNote({ ...d, unit_status: 'inactive', removed_at: '2026-12-01T00:00:00Z' })).toBeNull();
  });
});

describe('загварын сан', () => {
  const profile = (p: Partial<DeviceModel['config_profile']>) => ({
    config_profile: { steps: [], settings: [], sources: [], confirmed: false, ...p },
  });
  it('зааврын байдал', () => {
    const steps = [{ key: 'apn', command: 'x' }];
    expect(setupState(profile({}))).toBe('none');
    expect(setupState(profile({ steps }))).toBe('documented');
    expect(setupState(profile({ steps, confirmed: true }))).toBe('confirmed');
  });
  it('параметрийг тоогоор эрэмбэлнэ; шинэ алхам эвдэхгүй', () => {
    expect(sortedParams({ '16': 'a', '2': 'b', '239': 'c' }).map(([k]) => k)).toEqual(['2', '16', '239']);
    expect(stepLabel('шинэ')).toBe('шинэ');
  });
  it('зөвхөн http(s) холбоос', () => {
    expect(sourceHost('https://www.plaspy.com/x')).toBe('plaspy.com');
    expect(sourceHost('javascript:alert(1)')).toBeNull();
    expect(sourceHost('баримт')).toBeNull();
  });
});
