import { describe, expect, it, vi } from 'vitest';
import { call, VIEW_ONLY } from '@/geofences/geofence-api';
import { proxy } from '@/server/api-proxy';
import { parseServerEnv } from '@/server/env';
import { needsRefresh } from '@/server/oidc';
import { readSession, sessionCookie } from '@/server/session';
import { endSupportView, openSupportView } from '@/server/support-view';

const env = parseServerEnv({
  OIDC_ISSUER: 'http://localhost:8180/realms/gps',
  SESSION_SECRET: 'test_secret_test_secret_test_secret_123',
  API_URL: 'http://api.test:3100',
});
const opened = (over = {}) =>
  Response.json({
    token: 'sup_x',
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    user_id: 'u1',
    email: null,
    name: 'Бат',
    ...over,
  });

describe('дэмжлэгийн харах горим', () => {
  it('холбоос → session: cookie-д хадгалагдана, хугацаа дуусахад ч Keycloak-оор сунгахгүй', async () => {
    const s = await openSupportView(env, 'spl_x', () => Promise.resolve(opened()));
    if (s === 'gone') throw new Error('gone');
    expect(s).toMatchObject({ at: 'sup_x', sub: 'u1', email: 'Бат', support: true });
    const back = await readSession(env, (await sessionCookie(env, s)).value);
    expect(back).toEqual(s);
    expect(needsRefresh({ ...s, atExp: 0 })).toBe(false);
  });

  it('410 → gone; бусад алдаа throw', async () => {
    expect(await openSupportView(env, 'spl_x', () => Promise.resolve(new Response(null, { status: 410 })))).toBe(
      'gone',
    );
    await expect(
      openSupportView(env, 'spl_x', () => Promise.resolve(new Response(null, { status: 500 }))),
    ).rejects.toThrow('500');
  });

  it('API хүсэлт session token-оор явна; дуусгахад API хүрэхгүй ч унахгүй', async () => {
    const s = await openSupportView(env, 'spl_x', () => Promise.resolve(opened()));
    if (s === 'gone') throw new Error('gone');
    const upstream = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({})));
    await proxy(
      env,
      {
        method: 'GET',
        segments: ['units'],
        search: '',
        headers: new Headers(),
        sessionCookie: (await sessionCookie(env, s)).value,
        body: () => Promise.resolve(''),
      },
      upstream,
    );
    expect(new Headers(upstream.mock.calls[0]?.[1]?.headers).get('authorization')).toBe('Bearer sup_x');
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await endSupportView(env, s, () => Promise.reject(new Error('down')));
    expect(log).toHaveBeenCalledOnce();
  });

  it('хаалттай үйлдэл «хэрэглэгчид эрх алга» гэж уншигдахгүй', async () => {
    const reply = (code: string) => () => Promise.resolve(Response.json({ code }, { status: 403 }));
    await expect(call('chats', {}, reply('support_view_readonly'))).rejects.toMatchObject({
      status: VIEW_ONLY,
      message: 'Дэмжлэгийн харах горимд хаалттай',
    });
    await expect(call('chats', {}, reply('forbidden'))).rejects.toMatchObject({ status: 403 });
  });
});
