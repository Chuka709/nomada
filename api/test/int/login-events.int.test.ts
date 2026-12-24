// Нэвтрэлтийн түүх (M09): Keycloak-ийн үйл явдал → notify процесс → сан → `/v1/login-events`.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { createPool } from '../../src/db/pool';
import { type Notifier, startNotifier } from '../../src/notify/notifier';
import { loadNotifyEnv } from '../../src/notify/notify-env';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import type { LoginEventView } from '../../src/users/login-events.controller';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const seeds = buildSeed();
const t = seeds.find((s) => s.groups.length > 2) as TenantSeed;
const other = seeds.find((s) => s !== t && s.users.some((u) => u.email.startsWith('owner@'))) as TenantSeed;
const seedUser = (seed: TenantSeed, login: string) => {
  const u = seed.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const boss = seedUser(t, 'owner');
const dispatcher = seedUser(t, 'dispatcher');
const stranger = seedUser(other, 'owner');
const T0 = Date.now() - 600_000;
const id = (n: number) => `1e000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const event = (n: number, userId: string | undefined, error?: string) => ({
  id: id(n), time: T0 + n * 1000, type: error ? 'LOGIN_ERROR' : 'LOGIN', realmId: 'r', clientId: 'gps-web', ipAddress: '203.0.113.7',
  ...(userId ? { userId } : {}), ...(error ? { error } : { sessionId: `history-session-${String(n)}` }), details: { username: 'нууцлах@ёстой' },
});
const events = [
  event(1, dispatcher.idpSubject, 'invalid_user_credentials'),
  event(2, dispatcher.idpSubject),
  event(3, boss.idpSubject),
  event(4, stranger.idpSubject, 'user_disabled'),
  event(5, undefined, 'user_not_found'),
];

let api: TestApp;
let owner: Pool;
let kc: Server;
let notifier: Notifier;
const asked: URLSearchParams[] = [];

const list = async (query = '', as = boss) => {
  const r = await api.get(`/v1/login-events${query}`, as);
  expect(r.statusCode, r.rawPayload.toString()).toBe(200);
  return r.json() as { data: LoginEventView[]; next_cursor: string | null };
};
const clean = async () => {
  await owner.query('DELETE FROM login_events');
  await owner.query('DELETE FROM app.login_event_cursor');
  await owner.query(`DELETE FROM user_sessions WHERE session_id LIKE 'history-session-%'`);
};

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  await clean();
  await owner.query(`INSERT INTO user_sessions (tenant_id, user_id, session_id, browser, os) VALUES ($1, $2, 'history-session-2', 'Safari', 'iPhone')`, [t.tenant.id, dispatcher.id]);
  api = await startApp();
  kc = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    res.setHeader('content-type', 'application/json');
    if (u.pathname === '/realms/gps/protocol/openid-connect/token') {
      res.end(JSON.stringify({ access_token: 'int_test_token', expires_in: 300 }));
      return;
    }
    if (u.pathname !== '/admin/realms/gps/events' || req.headers.authorization !== 'Bearer int_test_token') {
      res.writeHead(403).end('{}');
      return;
    }
    asked.push(u.searchParams);
    const from = Number(u.searchParams.get('dateFrom'));
    res.end(JSON.stringify(events.filter((e) => e.time >= from)));
  });
  await new Promise<void>((r) => kc.listen(0, '127.0.0.1', r));
  notifier = await startNotifier(
    loadNotifyEnv({
      NOTIFY_DATABASE_URL: inject('notifyUrl'), NOTIFY_PORT: '0', WEB_URL: 'http://localhost:3000',
      LOGIN_EVENTS_REALM_URL: `http://127.0.0.1:${String((kc.address() as AddressInfo).port)}/realms/gps`,
      LOGIN_EVENTS_CLIENT_SECRET: 'int_test_secret', LOGIN_EVENTS_POLL_MS: '50',
    }),
    () => undefined,
  );
  await vi.waitFor(async () => {
    expect((await owner.query('SELECT 1 FROM login_events')).rowCount).toBe(4);
  }, 10_000);
}, 60_000);
afterAll(async () => {
  await notifier.close();
  await api.close();
  kc.closeAllConnections();
  await new Promise((r) => kc.close(r));
  await clean();
  await owner.end();
});

describe('/v1/login-events', () => {
  it('амжилттай, амжилтгүй нь шинэ нь эхэндээ; өөр байгууллагынх, танихгүй и-мэйл орохгүй', async () => {
    const r = await list();
    expect(r.next_cursor).toBeNull();
    expect(r.data.map((e) => [e.id, e.user.id, e.failure, e.browser, e.os])).toEqual([
      [id(3), boss.id, null, null, null],
      [id(2), dispatcher.id, null, 'Safari', 'iPhone'],
      [id(1), dispatcher.id, 'credentials', null, null],
    ]);
    expect(r.data[2]).toMatchObject({ at: new Date(T0 + 1000).toISOString(), ip: '203.0.113.7', user: { name: dispatcher.displayName, email: dispatcher.email } });
    expect((await list('', stranger)).data.map((e) => [e.id, e.failure])).toEqual([[id(4), 'disabled']]);
  });

  it('давтан уншихад давхардахгүй; хамгийн сүүлийнхээс хоёр минут ухарна', async () => {
    await vi.waitFor(() => {
      expect(Number(asked.at(-1)?.get('dateFrom'))).toBe(T0 + 5000 - 120_000);
    });
    expect(asked.at(-1)?.getAll('type')).toEqual(['LOGIN', 'LOGIN_ERROR']);
    expect((await owner.query('SELECT 1 FROM login_events')).rowCount).toBe(4);
    const metrics = await (await fetch(`http://127.0.0.1:${String(notifier.port)}/metrics`)).text();
    expect(metrics).toContain('notify_login_events_total 4');
    expect(metrics).toMatch(/notify_login_events_last_success_timestamp_seconds \d{10}/);
  });

  it('шүүлт, хуудаслалт', async () => {
    const ids = async (q: string) => (await list(q)).data.map((e) => e.id);
    expect(await ids('?result=failure')).toEqual([id(1)]);
    expect(await ids('?result=success')).toEqual([id(3), id(2)]);
    expect(await ids(`?user_id=${dispatcher.id}`)).toEqual([id(2), id(1)]);
    expect(await ids(`?from=${new Date(T0 + 2000).toISOString()}&to=${new Date(T0 + 3000).toISOString()}`)).toEqual([id(2)]);
    const first = await list('?limit=2');
    expect(first.data.map((e) => e.id)).toEqual([id(3), id(2)]);
    expect(await ids(`?limit=2&after=${first.next_cursor ?? ''}`)).toEqual([id(1)]);
    for (const q of ['?after=x', '?result=x', '?user_id=x', '?from=2026-01-02T00:00:00Z&to=2026-01-01T00:00:00Z']) {
      expect((await api.get(`/v1/login-events${q}`, boss)).statusCode, q).toBe(400);
    }
  });

  it('эрх: хэрэглэгч удирддаг хүн; өөрөөс нь илүү эрхтэй хүнийхийг харахгүй', async () => {
    expect((await api.get('/v1/login-events', dispatcher)).statusCode).toBe(403);
    const role = t.roles.find((r) => r.builtin === 'dispatcher')?.id;
    await owner.query(`INSERT INTO role_permissions VALUES ($1, $2, 'users.manage')`, [t.tenant.id, role]);
    try {
      expect((await list('', dispatcher)).data.map((e) => e.id)).toEqual([id(2), id(1)]);
    } finally {
      await owner.query(`DELETE FROM role_permissions WHERE tenant_id = $1 AND role_id = $2 AND permission = 'users.manage'`, [t.tenant.id, role]);
    }
  });
});
