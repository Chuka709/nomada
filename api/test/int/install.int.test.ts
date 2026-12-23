// Суурилуулалтын ажил, суурилуулагчийн нэвтрэлт (ADR-0023): холбоос, PIN, олон байгууллага, token-ий зааг, эрх хаагдах.
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import type { InstallerJobView, InstallerProfile } from '../../src/install/install.controller';
import type { JobInvite, JobView } from '../../src/install/jobs.controller';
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
const rival = user('owner', other);
const PIN = '482917';
const PHONE = '9988-7766';
const active = (s: TenantSeed) => s.units.filter((u) => u.status === 'active');
const unitOf = (s: TenantSeed, n = 0): string => active(s)[n]?.id ?? '';
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

let api: TestApp;
let owner: Pool;
let idp: FakeIdp;

const JOBS = '/v1/installation-jobs';
const input = (over: object = {}) => ({
  installer_name: 'Бат',
  installer_phone: PHONE,
  unit_ids: [unitOf(t)],
  expires_on: day(5),
  ...over,
});
const create = async (as = boss, over: object = {}): Promise<{ job: JobView; invite: JobInvite }> => {
  const r = await api.post(JOBS, as, input({ unit_ids: [unitOf(as === boss ? t : other)], ...over }));
  expect(r.statusCode, r.rawPayload.toString()).toBe(201);
  return r.json() as { job: JobView; invite: JobInvite };
};
const job = async (id: string, as = boss) => (await api.get(`${JOBS}/${id}`, as)).json() as JobView;
const check = (token: string) => api.post('/v1/installer-activation/check', undefined, { token });
const activate = (token: string, pin = PIN) => api.post('/v1/installer-activation', undefined, { token, pin });
const only = (): IdpUser => {
  const [u] = [...idp.users.values()];
  if (!u || idp.users.size !== 1) throw new Error(`Keycloak-д ${String(idp.users.size)} хэрэглэгч`);
  return u;
};
const me = (): TestUser => ({ tenantId: '', idpSubject: only().id, installer: true });
const myJobs = async (u = me()): Promise<InstallerJobView[]> => {
  const r = await api.get('/v1/install/jobs', u);
  expect(r.statusCode, r.rawPayload.toString()).toBe(200);
  return (r.json() as { data: InstallerJobView[] }).data;
};
const accept = (token: string, u = me()) => api.post('/v1/install/jobs/accept', u, { token });
const reinvite = (id: string, reset_pin = false, as = boss) => api.post(`${JOBS}/${id}/invite`, as, { reset_pin });

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  idp = await startFakeIdp('installer');
  api = await startApp(idp.env);
}, 300_000);
const clean = async () => {
  await owner.query('DELETE FROM installation_jobs');
  await owner.query('DELETE FROM app.installers');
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

describe('ажил үүсгэх', () => {
  it('холбоос → PIN → ажлаа харна', async () => {
    const { job: j, invite } = await create(boss, { note: 'Агуулахын хашаанд', new_unit_limit: 2 });
    expect(j).toMatchObject({ status: 'invited', installer_phone: '99887766', new_unit_limit: 2, detached: false, created_by: boss.displayName });
    expect(j.units.map((u) => u.id)).toEqual([unitOf(t)]);
    const { rows } = await owner.query('SELECT token_hash FROM installation_invites');
    expect(JSON.stringify(rows)).not.toContain(invite.token);

    expect((await check(invite.token)).json()).toEqual({ name: 'Бат', login: '99887766', organization: t.tenant.name, mode: 'set_pin' });
    expect((await activate(invite.token)).json()).toEqual({ login: '99887766' });
    expect(only()).toMatchObject({ username: '99887766', enabled: true, pin: PIN, attributes: {} });
    expect(await job(j.id)).toMatchObject({ status: 'accepted', invite_expires_at: null });
    const [mine] = await myJobs();
    expect(mine).toMatchObject({ id: j.id, organization: t.tenant.name, note: 'Агуулахын хашаанд', new_unit_limit: 2 });
    expect(mine?.units).toHaveLength(1);
    expect(mine?.units[0]).toMatchObject({ id: unitOf(t) });
    expect(typeof mine?.units[0]?.has_device).toBe('boolean');
  });

  it('буруу оролт', async () => {
    const bad: object[] = [
      { unit_ids: [] },
      { installer_phone: '12' },
      { installer_name: ' ' },
      { expires_on: day(-2) },
      { expires_on: day(40) },
      { expires_on: '2026-02-31' },
      { unit_ids: [unitOf(other)] },
      { new_unit_limit: 101 },
      { extra: 1 },
    ];
    for (const b of bad) expect((await api.post(JOBS, boss, input(b))).statusCode, JSON.stringify(b)).toBe(400);
    expect((await owner.query('SELECT 1 FROM installation_jobs')).rowCount).toBe(0);
  });

  it('дуусах өдрийн төгсгөл байгууллагын цагаар', async () => {
    const { job: j } = await create();
    expect(j.expires_on).toBe(day(5));
    const { rows } = await owner.query<{ d: string }>(
      `SELECT to_char($1::timestamptz AT TIME ZONE timezone, 'YYYY-MM-DD HH24:MI') AS d FROM tenants WHERE id = $2`,
      [j.expires_at, t.tenant.id],
    );
    expect(rows[0]?.d).toBe(`${day(6)} 00:00`);
  });

  it('эрхгүй хүн, харагдахгүй машин', async () => {
    expect((await api.post(JOBS, user('viewer'), input())).statusCode).toBe(403);
    expect((await api.get(JOBS, user('viewer'))).statusCode).toBe(403);
    const { job: j } = await create();
    // Бүлгийн эрхтэй паркийн менежер: seed-д байхгүй тул диспетчерийг түр өөрчилнө.
    const fleet = user('dispatcher');
    const manager = t.roles.find((r) => r.builtin === 'fleet_manager')?.id;
    await owner.query(`UPDATE users SET unit_access = 'groups', role_id = $3 WHERE tenant_id = $1 AND id = $2`, [t.tenant.id, fleet.id, manager]);
    try {
      expect((await api.post(JOBS, fleet, input())).statusCode).toBe(400);
      expect((await api.get(`${JOBS}/${j.id}`, fleet)).statusCode).toBe(404);
      expect(((await api.get(JOBS, fleet)).json() as { data: unknown[] }).data).toEqual([]);
      // Зөвхөн шинэ машины ажлыг үүсгэсэн хүн нь харна.
      expect((await api.post(JOBS, fleet, input({ unit_ids: [], new_unit_limit: 1 }))).statusCode).toBe(400);
      const [mine, , hidden] = t.groups.map((g) => g.id);
      await owner.query('INSERT INTO user_unit_groups (tenant_id, user_id, group_id) VALUES ($1, $2, $3)', [t.tenant.id, fleet.id, mine]);
      expect((await api.post(JOBS, fleet, input({ unit_ids: [], new_unit_limit: 1, new_unit_group_id: hidden }))).statusCode).toBe(400);
      const own = await create(fleet, { unit_ids: [], new_unit_limit: 1, new_unit_group_id: mine });
      expect((await job(own.job.id, fleet)).id).toBe(own.job.id);
    } finally {
      await owner.query('DELETE FROM user_unit_groups WHERE tenant_id = $1 AND user_id = $2', [t.tenant.id, fleet.id]);
      await owner.query('UPDATE users SET unit_access = $3, role_id = $4 WHERE tenant_id = $1 AND id = $2', [t.tenant.id, fleet.id, fleet.unitAccess, fleet.roleId]);
    }
  });

  it('хуудаслалт, хаагдсан ажил тусдаа', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.unshift((await create()).job.id);
    const page = async (q: string) => (await api.get(`${JOBS}?${q}`, boss)).json() as { data: JobView[]; next_after: string | null };
    const first = await page('limit=2');
    const second = await page(`limit=2&after=${first.next_after ?? ''}`);
    expect([...first.data, ...second.data].map((x) => x.id)).toEqual(ids);
    expect(second.next_after).toBeNull();
    expect((await api.post(`${JOBS}/${ids[0] ?? ''}/cancel`, boss)).statusCode).toBe(204);
    expect((await page('')).data.map((x) => x.id)).toEqual(ids.slice(1));
    expect((await page('status=closed')).data).toMatchObject([{ id: ids[0], status: 'cancelled' }]);
  });
});

describe('холбоос, PIN', () => {
  it('нэг л удаа; сул PIN холбоосыг үрэхгүй', async () => {
    const { invite } = await create();
    for (const bad of ['123456', '998877', '12345']) expect((await activate(invite.token, bad)).statusCode).toBe(400);
    expect((await activate(invite.token)).statusCode).toBe(200);
    expect((await activate(invite.token, '735182')).statusCode).toBe(410);
    expect((await check(invite.token)).statusCode).toBe(410);
    for (const x of ['x', `${invite.token.slice(0, -3)}AAA`, invite.token.replace('ins_', 'drv_')])
      expect((await check(x)).statusCode).toBe(410);
  });

  it('хоёр хүн зэрэг: нэг нь л PIN тавина', async () => {
    const { invite } = await create();
    const codes = (await Promise.all([activate(invite.token), activate(invite.token, '735182')])).map((r) => r.statusCode).sort();
    expect(codes).toEqual([200, 410]);
    expect(await myJobs()).toHaveLength(1);
  });

  it('Keycloak унасан: 503, холбоос үлдэнэ', async () => {
    const { invite } = await create();
    idp.down = true;
    expect((await activate(invite.token)).statusCode).toBe(503);
    idp.down = false;
    expect((await activate(invite.token)).statusCode).toBe(200);
  });

  it('PIN тавих зуур ажил цуцлагдвал бүртгэл үлдэхгүй', async () => {
    const { job: j, invite } = await create();
    idp.beforePin = async () => {
      expect((await api.post(`${JOBS}/${j.id}/cancel`, boss)).statusCode).toBe(204);
    };
    expect((await activate(invite.token)).statusCode).toBe(410);
    expect(idp.users.size).toBe(0);
  });

  it('шинэ холбоос хуучныг хүчингүй болгоно; хугацаа дууссан', async () => {
    const { job: j, invite } = await create();
    const next = (await reinvite(j.id)).json() as JobInvite;
    expect((await activate(invite.token)).statusCode).toBe(410);
    await owner.query(`UPDATE installation_invites SET expires_at = now() WHERE revoked_at IS NULL`);
    expect((await activate(next.token)).statusCode).toBe(410);
    expect(await job(j.id)).toMatchObject({ status: 'link_needed' });
  });
});

describe('олон байгууллага', () => {
  const both = async () => {
    const a = await create();
    expect((await activate(a.invite.token)).statusCode).toBe(200);
    const b = await create(rival);
    return { a, b };
  };

  it('бүртгэлтэй хүн өөрийн PIN-ээр нэвтэрч шинэ ажлаа авна', async () => {
    const { a, b } = await both();
    expect((await check(b.invite.token)).json()).toMatchObject({ mode: 'sign_in', organization: other.tenant.name });
    const again = await activate(b.invite.token, '735182');
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: 'sign_in' });
    expect(only().pin).toBe(PIN);
    expect((await accept(b.invite.token)).statusCode).toBe(204);
    expect((await accept(b.invite.token)).statusCode).toBe(410);
    expect((await myJobs()).map((x) => x.id).sort()).toEqual([a.job.id, b.job.id].sort());
  });

  it('өөр утсанд өгсөн ажлыг авахгүй, холбоос үлдэнэ', async () => {
    await both();
    const c = await create(rival, { installer_phone: '88001122' });
    const r = await accept(c.invite.token);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ code: 'other_phone' });
    expect((await check(c.invite.token)).statusCode).toBe(200);
  });

  it('PIN шинэчлэхэд бусад байгууллагын ажил салж, хуучин token шууд хүчингүй', async () => {
    const { a, b } = await both();
    const old = me();
    const reset = (await reinvite(b.job.id, true, rival)).json() as JobInvite;
    // Холбоос гаргаснаар юу ч өөрчлөгдөхгүй.
    expect((await myJobs(old)).map((x) => x.id)).toEqual([a.job.id]);
    expect((await check(reset.token)).json()).toMatchObject({ mode: 'set_pin' });
    expect((await activate(reset.token, '735182')).statusCode).toBe(200);
    expect((await api.get('/v1/install/jobs', old)).statusCode).toBe(403);
    expect(only()).toMatchObject({ pin: '735182' });
    expect((await myJobs()).map((x) => x.id)).toEqual([b.job.id]);
    expect(await job(a.job.id)).toMatchObject({ status: 'link_needed', detached: true, accepted_at: null });
    // A байгууллага шинэ холбоос өгвөл буцаж холбогдоно.
    const back = (await reinvite(a.job.id)).json() as JobInvite;
    expect((await accept(back.token)).statusCode).toBe(204);
    expect(await myJobs()).toHaveLength(2);
    expect(await job(a.job.id)).toMatchObject({ status: 'accepted', detached: false });
  });

  it('PIN шинэчлэх холбоос хоногт 3', async () => {
    const { job: j } = await create();
    for (let i = 0; i < 3; i++) expect((await reinvite(j.id, true)).statusCode).toBe(201);
    expect((await reinvite(j.id, true)).statusCode).toBe(429);
    expect((await reinvite(j.id)).statusCode).toBe(201);
  });

  it('өөр байгууллагын ажилд хүрэхгүй', async () => {
    const { job: j } = await create();
    expect((await api.get(`${JOBS}/${j.id}`, rival)).statusCode).toBe(404);
    expect((await api.patch(`${JOBS}/${j.id}`, rival, { expires_on: day(9) })).statusCode).toBe(404);
    expect((await reinvite(j.id, true, rival)).statusCode).toBe(404);
    expect((await api.post(`${JOBS}/${j.id}/cancel`, rival)).statusCode).toBe(404);
    expect(((await api.get(JOBS, rival)).json() as { data: unknown[] }).data).toEqual([]);
    expect(await job(j.id)).toMatchObject({ status: 'invited' });
  });
});

describe('эрх хаагдана', () => {
  it('цуцлах, хугацаа дуусах; сунгахад буцаж нээгдэнэ', async () => {
    const { job: j, invite } = await create();
    await activate(invite.token);
    await owner.query('UPDATE installation_jobs SET expires_at = now()');
    expect(await myJobs()).toEqual([]);
    expect(await job(j.id)).toMatchObject({ status: 'expired' });
    expect((await reinvite(j.id)).statusCode).toBe(409);
    expect((await api.patch(`${JOBS}/${j.id}`, boss, { expires_on: day(3) })).json()).toMatchObject({ status: 'accepted' });
    expect(await myJobs()).toHaveLength(1);
    expect((await api.post(`${JOBS}/${j.id}/cancel`, boss)).statusCode).toBe(204);
    expect(await myJobs()).toEqual([]);
    expect((await api.patch(`${JOBS}/${j.id}`, boss, { expires_on: day(3) })).statusCode).toBe(409);
  });

  it('token-ий зааг хоёр талдаа', async () => {
    const { invite } = await create();
    await activate(invite.token);
    for (const path of ['/v1/me', '/v1/units', '/v1/states', JOBS, '/v1/my/profile']) {
      const r = await api.get(path, me());
      expect(r.statusCode, path).toBe(403);
      expect(r.json()).toMatchObject({ code: 'installer_not_supported' });
    }
    expect((await api.get('/v1/install/jobs', boss)).json()).toMatchObject({ code: 'installer_only' });
    expect((await api.get('/v1/install/jobs', { ...boss, driver: true })).json()).toMatchObject({ code: 'installer_only' });
    expect((await api.get('/v1/install/jobs')).statusCode).toBe(401);
    // Ажилтны `sub` суурилуулагчийн realm-д хүчингүй.
    expect((await api.get('/v1/install/jobs', { ...boss, installer: true })).statusCode).toBe(403);
  });

  it('танилцуулга зөвшөөрөх', async () => {
    const { invite } = await create();
    await activate(invite.token);
    const profile = async () => (await api.get('/v1/install/profile', me())).json() as InstallerProfile;
    const before = await profile();
    expect(before).toMatchObject({ login: '99887766', consent: { accepted_at: null } });
    expect((await api.post('/v1/install/consent', me(), { version: 'хуучин' })).statusCode).toBe(400);
    expect((await api.post('/v1/install/consent', me(), { version: before.consent.version })).statusCode).toBe(204);
    const { accepted_at } = (await profile()).consent;
    expect(accepted_at).not.toBeNull();
    await api.post('/v1/install/consent', me(), { version: before.consent.version });
    expect((await profile()).consent.accepted_at).toBe(accepted_at);
  });
});
