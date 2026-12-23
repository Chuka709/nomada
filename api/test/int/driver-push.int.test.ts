// Жолоочийн push (ADR-0022 §7): апп бүртгүүлнэ → диспетчер бичнэ, маршрут гаргана → notify процесс → хуурамч push үйлчилгээ.
import { randomBytes, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createPool } from '../../src/db/pool';
import { type Notifier, startNotifier } from '../../src/notify/notifier';
import { loadNotifyEnv } from '../../src/notify/notify-env';
import { vapidPublicKey } from '../../src/notify/push-sender';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp, type TestUser } from './helpers/app';
import { type FakeIdp, startFakeIdp } from './helpers/fake-idp';
import { startFakePush } from './helpers/fake-push';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const t = buildSeed().find((s) => s.groups.length > 2) as TenantSeed;
const boss = t.users.find((u) => u.email.startsWith('owner@')) as TestUser;
const PRIVATE = randomBytes(32).toString('base64url');
const PUBLIC = vapidPublicKey(PRIVATE).toString('base64url');

let owner: Pool;
let api: TestApp;
let bare: TestApp;
let idp: FakeIdp;
let push: Awaited<ReturnType<typeof startFakePush>>;
let notifier: Notifier;
let one: { id: string; as: TestUser };
let two: { id: string; as: TestUser };

const driver = async (phone: string): Promise<{ id: string; as: TestUser }> => {
  const before = new Set(idp.users.keys());
  const { id } = (await api.post('/v1/drivers', boss, { name: `Жолооч ${phone}`, phone })).json() as { id: string };
  const { token } = (await api.post(`/v1/drivers/${id}/app-access`, boss)).json() as { token: string };
  expect((await api.post('/v1/driver-activation', undefined, { token, pin: '482917' })).statusCode).toBe(200);
  const sub = [...idp.users.keys()].find((k) => !before.has(k)) ?? '';
  return { id, as: { tenantId: t.tenant.id, idpSubject: sub, driver: true } };
};
const clean = async () => {
  for (const x of ['order_events', 'route_stop_orders', 'orders', 'routes', 'drivers']) {
    await owner.query(`DELETE FROM ${x} WHERE tenant_id = $1`, [t.tenant.id]);
  }
  await owner.query(`DELETE FROM users WHERE kind = 'driver'`);
};
const join = (as: TestUser, x: { endpoint: string; p256dh: string; auth: string }) =>
  api.post('/v1/my/push/devices', as, { endpoint: x.endpoint, p256dh: x.p256dh, auth: x.auth });
const devices = async (id: string): Promise<string[]> =>
  (await owner.query<{ e: string }>('SELECT endpoint AS e FROM driver_push_devices WHERE driver_id = $1 ORDER BY seen_at', [id])).rows.map((r) => r.e);
const tell = (id: string) => api.post(`/v1/chats/${id}/messages`, boss, { id: randomUUID(), body: 'Нууц хаяг: Баянзүрх 5' });
/** Хүлээлтийг алгасна. */
const ripe = () => owner.query('UPDATE driver_pushes SET due_at = now() WHERE due_at IS NOT NULL AND claim_id IS NULL');
const soon = (check: () => void | Promise<void>): Promise<void> => vi.waitFor(check, { timeout: 10_000, interval: 50 });

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  await clean();
  idp = await startFakeIdp();
  push = await startFakePush();
  api = await startApp({ ...idp.env, VAPID_PUBLIC_KEY: PUBLIC, PUSH_ALLOW_LOCAL: 'true' });
  bare = await startApp({ ...idp.env });
  notifier = await startNotifier(
    loadNotifyEnv({
      NOTIFY_DATABASE_URL: inject('notifyUrl'),
      NOTIFY_POLL_MS: '50',
      NOTIFY_PORT: '0',
      WEB_URL: 'http://localhost:3000',
      VAPID_PRIVATE_KEY: PRIVATE,
      VAPID_SUBJECT: 'https://nomada.test',
      PUSH_ALLOW_LOCAL: 'true',
    }),
    () => undefined,
  );
  one = await driver('88130001');
  two = await driver('88130002');
}, 300_000);
afterAll(async () => {
  await notifier.close();
  await clean();
  await api.close();
  await bare.close();
  await idp.close();
  await push.close();
  await owner.end();
});
beforeEach(async () => {
  await owner.query('DELETE FROM driver_push_devices');
  push.hits.length = 0;
  push.reply.status = 201;
});

describe('бүртгэл', () => {
  it('нийтийн түлхүүр; тохируулаагүй бол null, бүртгэхгүй', async () => {
    expect((await api.get('/v1/my/push', one.as)).json()).toEqual({ public_key: PUBLIC });
    expect((await bare.get('/v1/my/push', one.as)).json()).toEqual({ public_key: null });
    const x = push.browser('x');
    const body = { endpoint: 'https://fcm.googleapis.com/fcm/send/x', p256dh: x.p256dh, auth: x.auth };
    expect((await bare.post('/v1/my/push/devices', one.as, body)).statusCode).toBe(503);
  });

  it('давтан бүртгэхэд нэг мөр; утас өөр жолоочид шилжинэ; 5-аас илүүг хасна', async () => {
    const a = push.browser('a');
    expect((await join(one.as, a)).statusCode).toBe(204);
    expect((await join(one.as, a)).statusCode).toBe(204);
    expect(await devices(one.id)).toEqual([a.endpoint]);
    expect((await join(two.as, a)).statusCode).toBe(204);
    expect(await devices(one.id)).toEqual([]);
    for (let i = 0; i < 6; i += 1) await join(two.as, push.browser(`n${String(i)}`));
    expect(await devices(two.id)).toEqual([1, 2, 3, 4, 5].map((i) => `${push.base}/n${String(i)}`));
  });

  it('танигдаагүй үйлчилгээ, буруу түлхүүр', async () => {
    const a = push.browser('a');
    for (const x of [{ endpoint: 'https://evil.test/x' }, { endpoint: 'http://10.0.0.1/x' }, { p256dh: 'AAAA' }, { auth: 'x' }]) {
      expect((await join(one.as, { ...a, ...x })).statusCode).toBe(400);
    }
    expect((await api.get('/v1/my/push', boss)).statusCode).toBe(403);
  });
});

describe('илгээх', () => {
  it('диспетчерийн мессеж: зөвхөн төрөл очно, уншсан бол очихгүй', async () => {
    const a = push.browser('a');
    const other = push.browser('b');
    await join(one.as, a);
    await join(two.as, other);
    await tell(one.id);
    await tell(one.id);
    await ripe();
    await soon(() => {
      expect(push.hits).toHaveLength(1);
    });
    expect(push.hits[0]?.path).toBe('/a');
    expect(a.open(push.hits[0]?.body ?? Buffer.alloc(0))).toBe('{"kind":"message"}');

    await tell(one.id);
    await api.post('/v1/my/messages/read', one.as, { seq: 1_000 });
    await ripe();
    await soon(async () => {
      const { rows } = await owner.query<{ n: number }>('SELECT count(*)::int AS n FROM driver_pushes WHERE due_at IS NOT NULL');
      expect(rows[0]?.n).toBe(0);
    });
    expect(push.hits).toHaveLength(1);
  });

  it('оноосон машины маршрут', async () => {
    const a = push.browser('a');
    await join(one.as, a);
    const unit = t.units[0]?.id ?? '';
    await owner.query('DELETE FROM driver_assignments WHERE tenant_id = $1 AND unit_id = $2', [t.tenant.id, unit]);
    await owner.query(`INSERT INTO driver_assignments (tenant_id, driver_id, unit_id, started_at) VALUES ($1, $2, $3, now() - interval '1 day')`, [t.tenant.id, one.id, unit]);
    const o = (await api.post('/v1/orders', boss, { dropoff: { address: 'x', location: { lat: 47.9, lon: 106.9 } } })).json() as { id: string };
    const r = await api.post('/v1/routes', boss, {
      unit_id: unit,
      start_at: new Date(Date.now() + 60_000).toISOString(),
      stops: [{ orders: [{ order_id: o.id, action: 'dropoff' }] }],
    });
    expect(r.statusCode, JSON.stringify(r.json())).toBe(201);
    await ripe();
    await soon(() => {
      expect(push.hits.map((h) => a.open(h.body))).toEqual(['{"kind":"route"}']);
    });
  });

  it('410 — төхөөрөмж хасагдана; эрх хаах, алсаас гаргахад мөн', async () => {
    push.reply.status = 410;
    await join(one.as, push.browser('a'));
    await tell(one.id);
    await ripe();
    await soon(async () => {
      expect(await devices(one.id)).toEqual([]);
    });
    await join(one.as, push.browser('b'));
    expect((await api.post(`/v1/drivers/${one.id}/app-access/logout`, boss)).statusCode).toBe(204);
    expect(await devices(one.id)).toEqual([]);
    await join(two.as, push.browser('c'));
    expect((await api.delete(`/v1/drivers/${two.id}/app-access`, boss)).statusCode).toBe(204);
    expect(await devices(two.id)).toEqual([]);
  });

  it('хэмжүүрт дараалал харагдана', async () => {
    const text = await (await fetch(`http://127.0.0.1:${String(notifier.port)}/metrics`)).text();
    expect(text).toContain('notify_pending{channel="driver_push"} 0');
  });
});
