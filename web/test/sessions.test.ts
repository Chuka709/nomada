import { describe, expect, it, vi } from 'vitest';
import { reconnectIfAsked } from '@/realtime/kick';
import { deviceId, recordDevice } from '@/server/auth-flow';
import type { ServerEnv } from '@/server/env';
import {
  deviceName,
  endOtherSessions,
  endSession,
  endUserSession,
  endUserSessions,
  getSessions,
  getUserSessions,
  setNewDeviceMail,
} from '@/sessions/sessions-api';

const session = {
  id: 'a',
  current: true,
  browser: 'Chrome',
  os: 'Windows',
  mobile: false,
  ip: null,
  started_at: '2026-12-24T01:00:00Z',
  last_seen_at: '2026-12-24T01:00:00Z',
};
const list = (browser: string | null) => ({
  data: [{ ...session, browser, os: null }],
  other_push_devices: 0,
  new_device_mail: false,
});

describe('нэвтэрсэн төхөөрөмж', () => {
  it('нэр', () => {
    expect(deviceName(session)).toBe('Chrome, Windows');
    expect(deviceName({ browser: null, os: 'Linux' })).toBe('Linux');
    expect(deviceName({ browser: null, os: null })).toBe('Танигдаагүй хөтөч');
  });

  it('ажилтных: жагсаалт, нэгийг болон бүгдийг гаргах', async () => {
    const f = vi.fn<typeof fetch>((_, init) =>
      Promise.resolve(
        init?.method === 'DELETE'
          ? new Response(null, { status: 204 })
          : Response.json({ data: [session], other_push_devices: 2 }),
      ),
    );
    expect(await getUserSessions('u 1', f)).toEqual({ data: [session], other_push_devices: 2 });
    await endUserSession('u 1', 'a/b', f);
    await endUserSessions('u 1', f);
    expect(f.mock.calls.map((c) => [c[0], c[1]?.method ?? 'GET'])).toEqual([
      ['/api/v1/users/u%201/sessions', 'GET'],
      ['/api/v1/users/u%201/sessions/a%2Fb', 'DELETE'],
      ['/api/v1/users/u%201/sessions', 'DELETE'],
    ]);
  });

  it('энэ хөтөч нэргүй бол бүртгээд дахин уншина; бүртгэж чадаагүй ч жагсаалт гарна', async () => {
    let n = 0;
    const f = vi.fn<typeof fetch>((_, init) =>
      Promise.resolve(
        init?.method === 'PUT'
          ? new Response(null, { status: 204 })
          : Response.json(list((n += 1) === 1 ? null : 'Chrome')),
      ),
    );
    expect((await getSessions('UA', f)).data[0]?.browser).toBe('Chrome');
    expect(f.mock.calls.map((c) => [c[0], c[1]?.method ?? 'GET'])).toEqual([
      ['/api/v1/me/sessions', 'GET'],
      ['/api/v1/me/sessions/current', 'PUT'],
      ['/api/v1/me/sessions', 'GET'],
    ]);
    const broken = vi.fn<typeof fetch>((_, init) =>
      Promise.resolve(init?.method === 'PUT' ? new Response('', { status: 500 }) : Response.json(list(null))),
    );
    expect((await getSessions('UA', broken)).data).toHaveLength(1);
  });

  it('гаргах дуудлага', async () => {
    const f = vi.fn<typeof fetch>(() => Promise.resolve(new Response(null, { status: 204 })));
    await endSession('x/y', f);
    await endOtherSessions(f);
    await setNewDeviceMail(true, f);
    expect(f.mock.calls.map((c) => [c[0], c[1]?.method])).toEqual([
      ['/api/v1/me/sessions/x%2Fy', 'DELETE'],
      ['/api/v1/me/sessions', 'DELETE'],
      ['/api/v1/me/sessions/mail', 'PUT'],
    ]);
  });

  it('нэвтрэхэд хөтчөө бүртгэнэ; API унасан ч нэвтрэлт саадгүй', async () => {
    const env = { API_URL: 'http://api' } as ServerEnv;
    const f = vi.fn<typeof fetch>(() => Promise.resolve(new Response(null, { status: 204 })));
    const id = deviceId(undefined);
    await recordDevice(env, 't', 'UA', id, f);
    expect(f.mock.calls[0]?.[0]).toBe('http://api/v1/me/sessions/current');
    expect(f.mock.calls[0]?.[1]).toMatchObject({
      method: 'PUT',
      body: JSON.stringify({ user_agent: 'UA', device_id: id }),
    });
    // User-Agent нуусан хөтөч ч бүртгэгдэнэ.
    await recordDevice(env, 't', null, id, f);
    expect(f.mock.calls[1]?.[1]?.body).toContain('"user_agent":"-"');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(recordDevice(env, 't', 'UA', id, () => Promise.reject(new Error('down')))).resolves.toBeUndefined();
  });

  it('хөтчийн танигч: зөв cookie хэвээр, байхгүй эсвэл эвдэрсэн бол шинэ', () => {
    const id = deviceId(undefined);
    expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(deviceId(id)).toBe(id);
    expect(deviceId(`${id}x`)).not.toBe(`${id}x`);
    expect(deviceId(undefined)).not.toBe(id);
  });

  it('бодит цагийн холболт: зөвхөн «шинэ токен ав» кодоор дахин холбогдоно', () => {
    const client = { setToken: vi.fn(), connect: vi.fn() };
    expect(reconnectIfAsked(client, 3503)).toBe(false);
    expect(client.connect).not.toHaveBeenCalled();
    expect(reconnectIfAsked(client, 4500)).toBe(true);
    expect(client.setToken).toHaveBeenCalledWith('');
    expect(client.connect).toHaveBeenCalledOnce();
  });
});
