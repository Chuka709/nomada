// Жолоочийн аппын нэвтрэлт (ADR-0022): эрх нээх, холбоос, PIN, token-ий зааг, эрх хаагдах бүх зам.
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import type { AppAccessView } from '../../src/driver-app/app-access.controller';
import type { MyProfile } from '../../src/driver-app/my.controller';
import type { DriverView } from '../../src/drivers/drivers.controller';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp, type TestUser } from './helpers/app';
import { type FakeIdp, type IdpUser, startFakeIdp } from './helpers/fake-idp';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const seeds = buildSeed();
const t = seeds.find((s) => s.groups.length > 2) as TenantSeed;
const other = seeds.find((s) => s.tenant.id !== t.tenant.id) as TenantSeed;
const user = (login: string, s = t) => {
  const u = s.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const boss = user('owner');
const PIN = '482917';

let api: TestApp;
let owner: Pool;
let idp: FakeIdp;

const make = async (phone: string | null = '9911-2233', as = boss): Promise<string> => {
  const r = await api.post('/v1/drivers', as, { name: 'Бат', phone });
  expect(r.statusCode, r.rawPayload.toString()).toBe(201);
  return (r.json() as DriverView).id;
};
const url = (id: string, rest = '') => `/v1/drivers/${id}/app-access${rest}`;
const open = async (id: string, body?: object, as = boss): Promise<{ login: string; token: string }> => {
  const r = await api.post(url(id), as, body);
  expect(r.statusCode, r.rawPayload.toString()).toBe(201);
  return r.json() as { login: string; token: string };
};
const access = async (id: string) => (await api.get(url(id), boss)).json() as AppAccessView;
const activate = (token: string, pin = PIN) => api.post('/v1/driver-activation', undefined, { token, pin });
const only = (): IdpUser => {
  const [u] = [...idp.users.values()];
  if (!u || idp.users.size !== 1) throw new Error(`Keycloak-д ${String(idp.users.size)} хэрэглэгч`);
  return u;
};
const asDriver = (s = t): TestUser => ({ tenantId: s.tenant.id, idpSubject: only().id, driver: true });
const ready = async (): Promise<string> => {
  const id = await make();
  expect((await activate((await open(id)).token)).statusCode).toBe(200);
  return id;
};
const profile = (u = asDriver()) => api.get('/v1/my/profile', u);

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  idp = await startFakeIdp();
  api = await startApp(idp.env);
}, 300_000);
const clean = async () => {
  await owner.query('DELETE FROM drivers');
  await owner.query(`DELETE FROM users WHERE kind = 'driver'`);
};
beforeEach(async () => {
  await clean();
  idp.users.clear();
  idp.down = false;
});
afterAll(async () => {
  await clean();
  await api.close();
  await idp.close();
  await owner.end();
});

describe('эрх нээх, PIN тавих', () => {
  it('холбоос → PIN → нэвтэрнэ', async () => {
    const id = await make();
    expect(await access(id)).toMatchObject({ status: 'none', login: null });
    const { login, token } = await open(id);
    expect(login).toBe('99112233');
    expect(only()).toMatchObject({ enabled: false, attributes: { tenant_id: [t.tenant.id], driver_id: [id] } });
    expect(await access(id)).toMatchObject({ status: 'invited', login: '99112233', locked: false });
    // Token санд ил хадгалагдахгүй.
    const { rows } = await owner.query('SELECT token_hash FROM driver_app_invites');
    expect(JSON.stringify(rows)).not.toContain(token);

    const check = await api.post('/v1/driver-activation/check', undefined, { token });
    expect(check.json()).toEqual({ name: 'Бат', organization: t.tenant.name, login });
    expect((await activate(token)).json()).toEqual({ login });
    expect(only()).toMatchObject({ enabled: true, pin: PIN });
    expect(await access(id)).toMatchObject({ status: 'active' });
    expect((await profile()).json()).toMatchObject({ id, name: 'Бат', login, organization: t.tenant.name, unit: null });
  });

  it('холбоос нэг л удаа, сул PIN холбоосыг үрэхгүй', async () => {
    const { token } = await open(await make());
    for (const bad of ['123456', '991122', '12345', '48291a']) expect((await activate(token, bad)).statusCode).toBe(400);
    expect((await activate(token)).statusCode).toBe(200);
    expect((await activate(token, '735182')).statusCode).toBe(410);
    expect((await api.post('/v1/driver-activation/check', undefined, { token })).statusCode).toBe(410);
    expect(only().pin).toBe(PIN);
  });

  it('хуучин апп: нэвтрэлтгүй ч 426, хэлээрээ; шинэ, толгойгүй нь хэвээр (ADR-0037)', async () => {
    const id = await make();
    const { token } = await open(id);
    const check = (headers?: Record<string, string>) => api.post('/v1/driver-activation/check', undefined, { token }, headers);
    const old = await check({ 'x-app-version': '0', 'accept-language': 'en' });
    expect(old.statusCode).toBe(426);
    expect(old.json()).toMatchObject({ code: 'app_outdated', title: 'Upgrade Required', detail: 'Update the app' });
    expect((await check({ 'x-app-version': '1' })).statusCode).toBe(200);
    expect((await activate(token)).statusCode).toBe(200);
    expect((await api.get('/v1/my/profile', asDriver(), { 'x-app-version': '0' })).statusCode).toBe(426);
    expect((await profile()).statusCode).toBe(200);
  });

  it('хоёр хүн зэрэг: нэг нь л PIN тавина', async () => {
    const { token } = await open(await make());
    const codes = (await Promise.all([activate(token), activate(token, '735182')])).map((r) => r.statusCode).sort();
    expect(codes).toEqual([200, 410]);
  });

  it('хугацаа дууссан, буруу холбоос ижил 410', async () => {
    const id = await make();
    const { token } = await open(id);
    await owner.query(`UPDATE driver_app_invites SET expires_at = now() - interval '1 second'`);
    expect(await access(id)).toMatchObject({ status: 'expired', invite_expires_at: null });
    const wrong = `${token.slice(0, -3)}AAA`;
    for (const x of [token, wrong, 'x']) expect((await activate(x)).statusCode).toBe(410);
  });

  it('шинэ холбоос: хуучин PIN, холбоос, session хүчингүй', async () => {
    const id = await make();
    const first = await open(id);
    const second = await open(id);
    expect((await activate(first.token)).statusCode).toBe(410);
    expect((await activate(second.token)).statusCode).toBe(200);
    const before = only().logouts;
    await open(id);
    expect(only()).toMatchObject({ enabled: false, logouts: before + 1 });
    expect(await access(id)).toMatchObject({ status: 'invited', activated_at: null });
  });

  it('түгжигдсэн жолооч шинэ холбоосоор шууд нэвтэрнэ', async () => {
    const id = await ready();
    only().locked = true;
    expect((await activate((await open(id)).token)).statusCode).toBe(200);
    expect(only().locked).toBe(false);
  });

  it('PIN тавих зуур эрх хаагдвал нэвтрэхгүй', async () => {
    const id = await make();
    const { token } = await open(id);
    idp.beforePin = async () => {
      expect((await api.delete(url(id), boss)).statusCode).toBe(204);
    };
    expect((await activate(token)).statusCode).toBe(410);
    expect(only().pin).not.toBe(PIN);
    expect((await profile()).statusCode).toBe(403);
  });

  it('утасгүй бол нэр асууна; эзэлсэн нэрийг хэлнэ, өөр нэрээр болно', async () => {
    const a = await make(null);
    expect((await api.post(url(a), boss)).statusCode).toBe(400);
    expect((await api.post(url(a), boss, { login: 'a b' })).statusCode).toBe(400);
    await open(await make());
    const dup = await api.post(url(a), boss, { login: '99112233' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toMatchObject({ code: 'login_taken' });
    expect(dup.rawPayload.toString()).not.toContain('Бат');
    expect((await open(a, { login: 'Bat.2' })).login).toBe('bat.2');
  });

  it('Keycloak-д үүсээд санд бичигдээгүй үлдсэнийг үргэлжлүүлнэ', async () => {
    const id = await make();
    await open(id);
    const before = only().id;
    await owner.query('UPDATE drivers SET user_id = NULL');
    await owner.query(`DELETE FROM users WHERE kind = 'driver'`);
    await open(id);
    expect(only().id).toBe(before);
    idp.users.clear();
    await open(id);
    expect(only().id).not.toBe(before);
  });

  it('Keycloak унасан: 503, холбоос үрэгдэхгүй', async () => {
    const id = await make();
    const { token } = await open(id);
    idp.down = true;
    expect((await activate(token)).statusCode).toBe(503);
    expect((await api.post(url(id), boss)).statusCode).toBe(503);
    idp.down = false;
    expect((await activate(token)).statusCode).toBe(200);
    idp.down = true;
    expect(await access(id)).toMatchObject({ status: 'active', locked: null });
  });
});

describe('эрх хаагдана', () => {
  it('диспетчер хаах; Keycloak унасан ч API-д орохгүй', async () => {
    const id = await ready();
    expect((await profile()).statusCode).toBe(200);
    idp.down = true;
    expect((await api.delete(url(id), boss)).statusCode).toBe(204);
    idp.down = false;
    expect((await profile()).statusCode).toBe(403);
    expect(await access(id)).toMatchObject({ status: 'none', login: '99112233' });
    expect((await api.post(url(id, '/logout'), boss)).statusCode).toBe(409);
  });

  it('ажлаас гарахад хаагдаж, буцаахад өөрөө нээгдэхгүй', async () => {
    const id = await ready();
    expect((await api.patch(`/v1/drivers/${id}`, boss, { status: 'archived' })).statusCode).toBe(200);
    expect(only().pin).not.toBe(PIN);
    expect((await profile()).statusCode).toBe(403);
    expect((await api.post(url(id), boss)).statusCode).toBe(409);
    await api.patch(`/v1/drivers/${id}`, boss, { status: 'active' });
    expect((await profile()).statusCode).toBe(403);
    expect((await activate((await open(id)).token)).statusCode).toBe(200);
    expect((await profile()).statusCode).toBe(200);
  });

  it('жолоочийг устгахад Keycloak-оос ч устна', async () => {
    const id = await ready();
    const who = asDriver();
    expect((await api.delete(`/v1/drivers/${id}`, boss)).statusCode).toBe(204);
    expect(idp.users.size).toBe(0);
    expect((await profile(who)).statusCode).toBe(403);
  });

  it('гаргах, түгжээ тайлах', async () => {
    const id = await ready();
    const { logouts } = only();
    only().locked = true;
    expect(await access(id)).toMatchObject({ locked: true });
    expect((await api.post(url(id, '/unlock'), boss)).statusCode).toBe(204);
    expect(await access(id)).toMatchObject({ locked: false });
    expect((await api.post(url(id, '/logout'), boss)).statusCode).toBe(204);
    expect(only().logouts).toBe(logouts + 1);
    idp.down = true;
    expect((await api.post(url(id, '/logout'), boss)).statusCode).toBe(503);
  });

  it('зөвхөн drivers.manage', async () => {
    const id = await ready();
    const viewer = user('viewer');
    for (const r of [api.post(url(id), viewer), api.delete(url(id), viewer), api.post(url(id, '/logout'), viewer), api.post(url(id, '/unlock'), viewer)]) {
      expect((await r).statusCode).toBe(403);
    }
  });
});

describe('token-ий зааг', () => {
  it('жолооч зөвхөн /v1/my/*, ажилтан түүнд орохгүй', async () => {
    await ready();
    for (const path of ['/v1/me', '/v1/drivers', '/v1/units', '/v1/states', '/v1/orders', '/v1/routes']) {
      const r = await api.get(path, asDriver());
      expect(r.statusCode, path).toBe(403);
      expect(r.json()).toMatchObject({ code: 'driver_not_supported' });
    }
    expect((await profile(boss)).json()).toMatchObject({ code: 'driver_only' });
  });

  it('нэг realm-ийн sub нөгөөд нь хүчингүй', async () => {
    await ready();
    expect((await api.get('/v1/me', { tenantId: t.tenant.id, idpSubject: only().id })).statusCode).toBe(403);
    expect((await profile({ ...boss, driver: true })).statusCode).toBe(403);
    expect((await profile(asDriver(other))).statusCode).toBe(403);
  });

  it('оноогдсон машин, зөвшөөрөл', async () => {
    const id = await ready();
    const unit = t.units.find((u) => u.status === 'active');
    await api.post('/v1/driver-assignments', boss, { driver_id: id, unit_id: unit?.id });
    const before = (await profile()).json() as MyProfile;
    expect(before.unit).toMatchObject({ id: unit?.id, name: unit?.name });
    expect(before.consent.accepted_at).toBeNull();
    expect((await api.post('/v1/my/consent', asDriver(), { version: 'хуучин' })).statusCode).toBe(400);
    expect((await api.post('/v1/my/consent', asDriver(), { version: before.consent.version })).statusCode).toBe(204);
    const after = ((await profile()).json() as MyProfile).consent.accepted_at;
    expect(after).not.toBeNull();
    await api.post('/v1/my/consent', asDriver(), { version: before.consent.version });
    expect(((await profile()).json() as MyProfile).consent.accepted_at).toBe(after);
    expect((await access(id)).consent_at).toBe(after);
  });
});
