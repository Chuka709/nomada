import { describe, expect, it, vi } from 'vitest';
import {
  apiKeyUsage,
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
import { axisTop, count, errorShare, reason } from '@/api-keys/usage';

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
  usage_30d: { requests: 0, errors: 0 },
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
    expect(scopeLines(['geofences:write'])).toEqual(['Бичих: геозон нэмэх, засах, устгах']);
    expect(scopeLines(['x:read'])).toEqual(['Унших: x:read']);
  });
  it('хэрэглээ: хүсэлт, тоо, хувь, шалтгаан', async () => {
    const u = { days: [{ date: '2026-12-24', requests: 3, errors: 1 }], statuses: [{ status: 200, requests: 2 }] };
    const f = reply(u);
    expect(await apiKeyUsage('k/1', 90, f)).toEqual(u);
    expect(f.mock.calls[0]?.[0]).toBe('/api/v1/api-keys/k%2F1/usage?days=90');
    expect(count(1234567)).toBe('1\u00a0234\u00a0567');
    expect([errorShare(0, 5), errorShare(1, 1000), errorShare(1, 4), errorShare(999, 1000), errorShare(5, 5)]).toEqual([
      '0%',
      '1%-иас бага',
      '25%',
      '99%-иас их',
      '100%',
    ]);
    expect([reason(429).title, reason(503).title, reason(418).title]).toEqual([
      'Хэт олон хүсэлт',
      'Nomada-гийн алдаа',
      'Бусад алдаа',
    ]);
    expect([0, 1, 3, 10, 11, 480, 501].map(axisTop)).toEqual([1, 1, 3, 10, 20, 500, 600]);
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
