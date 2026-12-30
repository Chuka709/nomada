import { NextRequest } from 'next/server';
import * as oidc from 'openid-client';
import { describe, expect, it, vi } from 'vitest';
import { startLogin } from '@/server/auth-flow';
import type { ServerEnv } from '@/server/env';
import { STAFF } from '@/server/env';
import { applyMfaPolicy, MFA_SETUP_URL } from '@/users/mfa-api';

vi.mock('@/server/oidc', () => ({
  callbackUrl: () => 'http://web/auth/callback',
  oidcConfig: () =>
    Promise.resolve(
      new oidc.Configuration({ issuer: 'https://kc', authorization_endpoint: 'https://kc/auth' }, 'gps-web'),
    ),
}));

const env = { APP_URL: 'http://web', SESSION_SECRET: 's'.repeat(43), realm: STAFF } as ServerEnv;
const target = async (e: ServerEnv, path: string): Promise<URL> =>
  new URL((await startLogin(e, new NextRequest(`http://web${path}`))).headers.get('location') ?? '');

describe('хоёр шатлалт нэвтрэлт', () => {
  it('асаах холбоос Keycloak-д апп холбуулна; энгийн нэвтрэлт, жолоочийн апп үгүй', async () => {
    expect((await target(env, MFA_SETUP_URL)).searchParams.get('kc_action')).toBe('CONFIGURE_TOTP');
    expect((await target(env, '/auth/login?to=/map')).searchParams.has('kc_action')).toBe(false);
    expect((await target(env, '/auth/login?setup=delete_account')).searchParams.has('kc_action')).toBe(false);
    const driver = { ...env, realm: { ...STAFF, kind: 'driver' } } as ServerEnv;
    expect((await target(driver, '/m/auth/login?setup=mfa')).searchParams.has('kc_action')).toBe(false);
  });

  it('бодлогыг дуустал хэсэгчлэн; ахицгүй бол төгсгөлгүй давтахгүй', async () => {
    const replies = (left: number[]) =>
      vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ everyone: true, remaining: left.shift() ?? 9 })));
    const seen: number[] = [];
    const f = replies([25, 5, 0]);
    expect(await applyMfaPolicy((p) => seen.push(p.remaining), f)).toEqual({ everyone: true, remaining: 0 });
    expect(seen).toEqual([25, 5, 0]);
    expect(f.mock.calls[0]?.[0]).toBe('/api/v1/mfa-policy/apply');
    const stuck = replies([3, 3, 3]);
    expect((await applyMfaPolicy(() => undefined, stuck)).remaining).toBe(3);
    expect(stuck).toHaveBeenCalledTimes(2);
  });
});
