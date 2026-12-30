import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import nextConfig from '../next.config';
import { config, proxy } from '@/proxy';
import { contentSecurityPolicy } from '@/server/csp';
import { parseServerEnv } from '@/server/env';

const directives = (policy: string | null): Map<string, string[]> =>
  new Map((policy ?? '').split('; ').map((d) => [d.split(' ')[0] ?? '', d.split(' ').slice(1)]));

const ENV = {
  OIDC_ISSUER: 'https://auth.example/realms/gps',
  SESSION_SECRET: 'x'.repeat(32),
  APP_URL: 'https://app.example',
  REALTIME_ORIGIN: 'wss://rt.example',
  API_PUBLIC_URL: 'https://api.example',
};

afterEach(() => vi.unstubAllEnvs());

describe('хуудасны CSP', () => {
  it('inline скрипт, eval, гадны скрипт, маягт, iframe-ийг зөвшөөрөхгүй', () => {
    const d = directives(contentSecurityPolicy('abc', { connect: ['https://map.example'] }));
    expect(d.get('default-src')).toEqual(["'self'"]);
    expect(d.get('script-src')).toEqual(["'self'", "'nonce-abc'"]);
    expect(d.get('style-src')).toEqual(["'self'", "'nonce-abc'"]);
    expect(d.get('connect-src')).toEqual(["'self'", 'https://map.example']);
    expect(d.get('form-action')).toEqual(["'self'"]);
    for (const k of ['object-src', 'base-uri', 'frame-ancestors', 'frame-src']) expect(d.get(k)).toEqual(["'none'"]);
  });

  it('хүсэлт бүрд шинэ nonce; Next-д хүсэлтээр, хөтчид хариугаар ижил бодлого очно', () => {
    for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
    vi.stubEnv('NODE_ENV', 'production');
    // Хэрэглэгчийн илгээсэн толгой nonce-г тогтоож чадахгүй.
    const req = () =>
      new NextRequest('https://app.example/map', { headers: { 'content-security-policy': "script-src 'nonce-evil'" } });
    const [a, b] = [proxy(req()), proxy(req())];
    const policy = a.headers.get('content-security-policy');
    expect(policy).not.toBe(b.headers.get('content-security-policy'));
    expect(policy).toMatch(/'nonce-[A-Za-z0-9+/]{22}=='/);
    expect(policy).not.toMatch(/evil|unsafe-eval/);
    expect(a.headers.get('x-middleware-request-content-security-policy')).toBe(policy);
    expect(directives(policy).get('connect-src')).toContain('wss://rt.example');
    expect(directives(policy).get('form-action')).toEqual(["'self'", 'https://auth.example']);
  });

  it('хуудас бүрд үйлчилнэ; API-ийн файл, жолоочийн аппын бодлогыг дарахгүй', () => {
    const re = new RegExp(`^${config.matcher}$`);
    for (const p of ['/', '/map', '/units/1/copy', '/mail', '/export', '/support-view', '/байхгүй'])
      expect(re.test(p), p).toBe(true);
    for (const p of ['/api/v1/units', '/m/home', '/_next/static/chunks/a.js', '/i18n/en.js'])
      expect(re.test(p), p).toBe(false);
  });

  it('жолоочийн аппын толгой ерөнхийгөөс хойно тул дарж бичнэ', async () => {
    const all = (await nextConfig.headers?.()) ?? [];
    expect(all[0]?.source).toBe('/:path*');
    expect(all.at(-1)?.headers).toContainEqual({ key: 'referrer-policy', value: 'no-referrer' });
  });

  it('production-д бодит цагийн хаяг мартагдвал асахгүй', () => {
    expect(parseServerEnv(ENV).REALTIME_ORIGIN).toBe('wss://rt.example');
    expect(() => parseServerEnv({ ...ENV, REALTIME_ORIGIN: undefined })).toThrow(/REALTIME_ORIGIN/);
    expect(() => parseServerEnv({ ...ENV, API_PUBLIC_URL: undefined })).toThrow(/API_PUBLIC_URL/);
    expect(() => parseServerEnv({ ...ENV, REALTIME_ORIGIN: 'wss://rt.example; script-src *' })).toThrow(
      /REALTIME_ORIGIN/,
    );
  });
});
