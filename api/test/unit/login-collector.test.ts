import { describe, expect, it, vi } from 'vitest';
import type { LoginEvent } from '../../src/idp/login-events';
import { LoginEventCollector, type LoginEventDb } from '../../src/notify/login-collector';
import { loadNotifyEnv } from '../../src/notify/notify-env';

const event = (n: number): LoginEvent => ({ id: String(n), at: n, subject: 's', error: null, session: 'x', ip: null });
const setup = (since: Date | null, all: LoginEvent[]) => {
  const got: string[][] = [];
  const db: LoginEventDb = {
    loginEventsSince: () => Promise.resolve(since),
    recordLoginEvents: (realm, e) => {
      expect(realm).toBe('driver');
      got.push(e.map((x) => x.id));
      return Promise.resolve(e.length);
    },
  };
  const page = vi.fn((_: Date, first: number, max: number) => Promise.resolve(all.slice(first, first + max)));
  const log = vi.fn();
  return { got, page, log, c: new LoginEventCollector(db, { realm: 'driver', page, pollMs: 1, log, pageSize: 2 }) };
};

describe('нэвтрэлтийн түүх цуглуулагч', () => {
  it('хуудас дүүрэн бол дараагийнхыг, хоёр минут ухарч уншина', async () => {
    const s = setup(new Date(1_000_000), [1, 2, 3].map(event));
    await s.c.collect();
    expect(s.got).toEqual([['1', '2'], ['3']]);
    expect(s.page.mock.calls.map((c) => [c[0].getTime(), c[1], c[2]])).toEqual([[880_000, 0, 2], [880_000, 2, 2]]);
    expect(s.c.recorded).toBe(3);
    expect(s.c.lastSuccessAt).not.toBeNull();
  });

  it('анх удаа долоо хоногоос; хоосон ч санг дуудна (нэр нөхөх, цэвэрлэх)', async () => {
    const s = setup(null, []);
    await s.c.collect();
    expect(s.got).toEqual([[]]);
    expect(Date.now() - (s.page.mock.calls[0]?.[0].getTime() ?? 0)).toBeGreaterThan(7 * 86_400_000);
  });

  it('Keycloak унахад нэг л удаа мэдэгдэж, сэргэхэд үргэлжилнэ; зогсоход дуусна', async () => {
    const s = setup(null, []);
    s.page.mockRejectedValueOnce(new Error('x')).mockRejectedValueOnce(new Error('x'));
    const stop = new AbortController();
    const running = s.c.run(stop.signal);
    await vi.waitFor(() => {
      expect(s.c.lastSuccessAt).not.toBeNull();
    });
    stop.abort();
    await running;
    expect(s.log.mock.calls.map((c) => String(c[0]))).toEqual(['warn', 'info']);
  });

  it('нууц тавьсан бол realm заавал', () => {
    const base = { NOTIFY_DATABASE_URL: 'postgresql://u:p@h/db', WEB_URL: 'http://localhost:3000', LOGIN_EVENTS_CLIENT_SECRET: 'x' };
    expect(() => loadNotifyEnv(base)).toThrow('LOGIN_EVENTS_REALM_URL');
    expect(loadNotifyEnv({ ...base, LOGIN_EVENTS_REALM_URL: 'http://k/realms/gps' }).LOGIN_EVENTS_POLL_MS).toBe(15_000);
    const none = { ...base, LOGIN_EVENTS_CLIENT_SECRET: '' };
    for (const r of ['DRIVER', 'INSTALLER']) {
      expect(() => loadNotifyEnv({ ...none, [`LOGIN_EVENTS_${r}_CLIENT_SECRET`]: 'x' })).toThrow(`LOGIN_EVENTS_${r}_REALM_URL`);
    }
    expect(loadNotifyEnv({ ...base, LOGIN_EVENTS_CLIENT_SECRET: '' }).LOGIN_EVENTS_CLIENT_SECRET).toBeUndefined();
  });
});
