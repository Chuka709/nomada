import { describe, expect, it, vi } from 'vitest';
import {
  createApiKey,
  expiresAt,
  listApiKeys,
  parseIps,
  revokeApiKey,
  rotateApiKey,
  SCOPE_GROUPS,
  scopeLines,
  SCOPES,
} from '@/api-keys/api-keys-api';

const KEY = {
  id: 'k/1',
  name: 'TMS',
  hint: 'abcd',
  scopes: ['orders:read'],
  groups: null,
  allowed_ips: [],
  expires_at: null,
  status: 'active',
  last_used_at: null,
  last_used_ip: null,
  previous_expires_at: null,
  created_at: '2026-12-23T00:00:00Z',
  created_by: null,
};
const reply = (body: unknown, status = 200) =>
  vi.fn<typeof fetch>(() => Promise.resolve(new Response(body === null ? null : JSON.stringify(body), { status })));

describe('API түлхүүр', () => {
  it('жагсаалт, үүсгэх, солих, цуцлах', async () => {
    expect(await listApiKeys(reply({ data: [KEY] }))).toEqual([KEY]);
    const f = reply({ api_key: KEY, key: 'nmd_x' }, 201);
    const input = { name: 'TMS', scopes: ['orders:read' as const], group_ids: null, allowed_ips: [] };
    expect((await createApiKey(input, f)).key).toBe('nmd_x');
    expect(JSON.parse(f.mock.calls[0]?.[1]?.body as string)).toEqual(input);
    const r = reply({ api_key: KEY, key: 'nmd_y' });
    await rotateApiKey('k/1', false, r);
    expect(r.mock.calls[0]?.[0]).toBe('/api/v1/api-keys/k%2F1/rotate');
    expect(JSON.parse(r.mock.calls[0]?.[1]?.body as string)).toEqual({ keep_previous: false });
    const d = reply(null, 204);
    await revokeApiKey('k/1', d);
    expect(d.mock.calls[0]?.[1]?.method).toBe('DELETE');
  });
  it('эрх: бүгд маягтад бий; жагсаалтад унших, бичих нь тусдаа', () => {
    expect(SCOPE_GROUPS.flatMap((g) => g.scopes)).toEqual([...SCOPES]);
    expect(scopeLines(['units:read', 'states:read'])).toEqual(['Унших: машин, байршил']);
    expect(scopeLines(['orders:read', 'orders:write'])).toEqual([
      'Унших: захиалга',
      'Бичих: захиалга нэмэх, засах, цуцлах',
    ]);
    expect(scopeLines(['x:read'])).toEqual(['Унших: x:read']);
  });
  it('хугацаа: хэвээр бол илгээхгүй', () => {
    const now = new Date('2026-12-23T00:00:00Z');
    expect(expiresAt('keep', now)).toBeUndefined();
    expect(expiresAt('never', now)).toBeNull();
    expect(expiresAt('90', now)).toBe('2027-03-23T00:00:00.000Z');
  });
  it('IP: мөр, таслал, зай; давхардалгүй', () => {
    expect(parseIps(' 10.0.0.1, 10.0.0.0/8\n10.0.0.1;::1 ')).toEqual(['10.0.0.1', '10.0.0.0/8', '::1']);
    expect(parseIps(' \n')).toEqual([]);
  });
});
