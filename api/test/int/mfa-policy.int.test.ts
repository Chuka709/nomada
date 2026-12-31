// Хоёр шатлалт нэвтрэлтийн бодлого (M09, ADR-0038): өөрийн төлөв, бүх ажилтанд заавал болгох, хэсэгчлэн хэрэгжүүлэх.
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { MFA_BATCH } from '../../src/users/mfa-policy.controller';
import { startApp, type TestApp, type TestUser } from './helpers/app';
import { type FakeIdp, type IdpUser, startFakeIdp } from './helpers/fake-idp';

const [T, OTHER] = ['e8000000-0000-7000-8000-0000000003fa', 'e8000000-0000-7000-8000-0000000003fb'];
let api: TestApp;
let owner: Pool;
let idp: FakeIdp;
let ownerRole: string;
let viewerRole: string;
let boss: TestUser;
let clerk: TestUser;

async function person(tenant: string, role: string, email: string): Promise<{ who: TestUser; id: string; kc: IdpUser }> {
  const kc: IdpUser = { id: randomUUID(), username: email, enabled: true, attributes: { tenant_id: [tenant] }, logouts: 0, locked: false, requiredActions: [], otp: false };
  idp.users.set(kc.id, kc);
  const r = await owner.query<{ id: string }>(
    `INSERT INTO users (tenant_id, idp_subject, email, display_name, role_id, unit_access) VALUES ($1, $2, $3, $3, $4, 'all') RETURNING id::text AS id`,
    [tenant, kc.id, email, role]);
  return { who: { tenantId: tenant, idpSubject: kc.id }, id: r.rows[0]?.id ?? '', kc };
}
const role = async (tenant: string, name: string, permissions: string[]): Promise<string> => {
  const id = randomUUID();
  await owner.query('INSERT INTO roles (id, tenant_id, name) VALUES ($1, $2, $3)', [id, tenant, name]);
  await owner.query('INSERT INTO role_permissions (tenant_id, role_id, permission) SELECT $1, $2, x FROM unnest($3::text[]) x', [tenant, id, permissions]);
  return id;
};
const policy = async (who = boss) => (await api.get('/v1/mfa-policy', who)).json();
const set = (everyone: boolean, who = boss) => api.put('/v1/mfa-policy', who, { everyone });
const apply = () => api.post('/v1/mfa-policy/apply', boss, {});

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  idp = await startFakeIdp('user');
  api = await startApp(idp.env);
}, 300_000);
beforeEach(async () => {
  idp.down = false;
  idp.users.clear();
  await owner.query('DELETE FROM users WHERE tenant_id = ANY($1::uuid[])', [[T, OTHER]]);
  await owner.query('DELETE FROM roles WHERE tenant_id = ANY($1::uuid[])', [[T, OTHER]]);
  await owner.query('DELETE FROM tenants WHERE id = ANY($1::uuid[])', [[T, OTHER]]);
  await owner.query(`INSERT INTO tenants (id, name, unit_limit) VALUES ($1, 'Бодлого', 5), ($2, 'Бодлого өөр', 5)`, [T, OTHER]);
  ownerRole = await role(T, 'Удирдах', ['users.manage', 'positions.view']);
  viewerRole = await role(T, 'Харах', ['positions.view']);
  const b = await person(T, ownerRole, 'boss@mp.test');
  b.kc.otp = true;
  boss = b.who;
  clerk = (await person(T, viewerRole, 'clerk@mp.test')).who;
});
afterAll(async () => {
  await owner.query('DELETE FROM users WHERE tenant_id = ANY($1::uuid[])', [[T, OTHER]]);
  await owner.query('DELETE FROM roles WHERE tenant_id = ANY($1::uuid[])', [[T, OTHER]]);
  await owner.query('DELETE FROM tenants WHERE id = ANY($1::uuid[])', [[T, OTHER]]);
  await api.close();
  await idp.close();
  await owner.end();
});

describe('хоёр шатлалт нэвтрэлтийн бодлого', () => {
  it('өөрийн төлөв: асаалттай эсэх, яагаад заавал', async () => {
    const mine = async (who: TestUser) => (await api.get('/v1/me/mfa', who)).json();
    expect(await mine(boss)).toEqual({ enabled: true, required: false, recommended: true });
    expect(await mine(clerk)).toEqual({ enabled: false, required: false, recommended: false });
    expect((await set(true)).statusCode).toBe(200);
    expect(await mine(clerk)).toEqual({ enabled: false, required: true, recommended: false });
    idp.down = true;
    expect(await mine(clerk)).toEqual({ enabled: null, required: true, recommended: false });
  });

  it('эрхгүй хүн харахгүй, тавихгүй; өөрөө асаагаагүй бол бусдаас шаардахгүй', async () => {
    for (const r of [api.get('/v1/mfa-policy', clerk), set(true, clerk), api.post('/v1/mfa-policy/apply', clerk, {})]) expect((await r).statusCode).toBe(403);
    expect((await api.put('/v1/mfa-policy', boss, {})).statusCode).toBe(400);
    const me = idp.users.get(boss.idpSubject);
    if (me) me.otp = false;
    expect((await set(true)).statusCode).toBe(409);
    idp.down = true;
    expect((await set(true)).statusCode).toBe(503);
    expect(await policy()).toEqual({ everyone: false, remaining: 0 });
  });

  it('хэсэгчлэн: апп холбоогүйг л гаргана; Keycloak унавал үлдсэнээс үргэлжилнэ; өөр байгууллагад хүрэхгүй', async () => {
    const other = await person(OTHER, await role(OTHER, 'Харах', ['positions.view']), 'x@mp-other.test');
    const ready = await person(T, viewerRole, 'ready@mp.test');
    ready.kc.otp = true;
    const many = [];
    for (let i = 0; i < MFA_BATCH; i += 1) many.push(await person(T, viewerRole, `m${String(i)}@mp.test`));
    expect((await set(true)).json()).toEqual({ everyone: true, remaining: MFA_BATCH + 3 });
    idp.down = true;
    expect((await apply()).statusCode).toBe(503);
    idp.down = false;
    expect(await policy()).toEqual({ everyone: true, remaining: MFA_BATCH + 3 });
    expect((await apply()).json()).toEqual({ everyone: true, remaining: 3 });
    expect((await apply()).json()).toEqual({ everyone: true, remaining: 0 });
    for (const m of many) expect(m.kc).toMatchObject({ requiredActions: ['CONFIGURE_TOTP'], logouts: 1 });
    expect(ready.kc).toMatchObject({ requiredActions: [], logouts: 0 });
    expect(idp.users.get(boss.idpSubject)).toMatchObject({ logouts: 0 });
    expect(other.kc).toMatchObject({ requiredActions: [], logouts: 0 });
    // Дахин асаахад эхнээс нь эхлэхгүй; унтрааж асаавал эхнээс нь.
    expect((await set(true)).json()).toEqual({ everyone: true, remaining: 0 });
    expect((await set(false)).json()).toEqual({ everyone: false, remaining: 0 });
    expect((await set(true)).json()).toEqual({ everyone: true, remaining: MFA_BATCH + 3 });
  });

  it('бодлоготой үед: урилга, үүрэг солих, эргүүлж нээх, апп салгах бүгд шаардана', async () => {
    const off = await person(T, viewerRole, 'off@mp.test');
    await owner.query(`UPDATE users SET status = 'disabled' WHERE id = $1`, [off.id]);
    const late = await person(T, viewerRole, 'late@mp.test');
    await set(true);
    // Шаардлага хараахан тавигдаагүй хүнд удирдах эрх өгвөл тэр дор нь.
    expect((await api.patch(`/v1/users/${late.id}`, boss, { role_id: ownerRole })).statusCode).toBe(200);
    expect(late.kc).toMatchObject({ requiredActions: ['CONFIGURE_TOTP'], logouts: 1 });
    await apply();
    expect(await policy()).toEqual({ everyone: true, remaining: 0 });

    const invited = await api.post('/v1/users', boss, { email: 'new@mp.test', display_name: 'Шинэ', role_id: viewerRole, group_ids: null });
    expect(invited.json()).toMatchObject({ user: { mfa_required: true } });
    const roles = (await api.get('/v1/roles', boss)).json() as { data: { mfa_required: boolean }[] };
    expect(roles.data.map((r) => r.mfa_required)).toEqual(roles.data.map(() => true));
    const kc = [...idp.users.values()].find((u) => u.username === 'new@mp.test');
    expect(kc).toMatchObject({ requiredActions: ['UPDATE_PASSWORD', 'CONFIGURE_TOTP'], links: [['UPDATE_PASSWORD', 'CONFIGURE_TOTP']] });

    expect((await api.patch(`/v1/users/${off.id}`, boss, { status: 'active' })).statusCode).toBe(200);
    expect(off.kc.requiredActions).toEqual(['CONFIGURE_TOTP']);
    Object.assign(off.kc, { otp: true, requiredActions: [] });
    expect((await api.post(`/v1/users/${off.id}/reset-mfa`, boss, {})).statusCode).toBe(204);
    expect(off.kc).toMatchObject({ otp: false, requiredActions: ['CONFIGURE_TOTP'] });
    // Шинэ, эргүүлж нээсэн хүн дахин «үлдсэн»-д орохгүй.
    expect(await policy()).toEqual({ everyone: true, remaining: 0 });
    expect((await api.get('/v1/audit-log?object_type=tenant', boss)).rawPayload.toString()).toContain('mfa_everyone');
  });
});
