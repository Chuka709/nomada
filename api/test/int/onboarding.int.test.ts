// Эхлэх алхам (M09): бодит өгөгдлөөс тооцно; эрх, модуль, машины хүрээ, өөр байгууллага.
import Redis from 'iovalkey';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { PERMISSIONS } from '../../src/access/builtin-roles';
import { createPool } from '../../src/db/pool';
import type { OnboardingStep } from '../../src/onboarding/onboarding.controller';
import { stateKey } from '../../src/state/state-store';
import { startApp, type TestApp, type TestUser } from './helpers/app';

const T = 'e7000000-0000-7000-8000-0000000000a1';
const O = 'e7000000-0000-7000-8000-0000000000b1';
const UNIT = 'e7000000-0000-7000-8000-0000000000d1';
const boss: TestUser = { tenantId: T, idpSubject: 'onb-boss' };
const groupsOnly: TestUser = { tenantId: T, idpSubject: 'onb-groups' };
const viewer: TestUser = { tenantId: T, idpSubject: 'onb-viewer' };
const stranger: TestUser = { tenantId: O, idpSubject: 'onb-other' };

let api: TestApp;
let noStores: TestApp;
let owner: Pool;
let valkey: Redis;
const steps = async (u: TestUser, app = api): Promise<Partial<Record<string, boolean | null>>> => {
  const r = await app.get('/v1/onboarding', u);
  expect(r.statusCode).toBe(200);
  return Object.fromEntries((r.json() as { data: OnboardingStep[] }).data.map((s) => [s.key, s.done]));
};
const addUser = (t: string, role: string, sub: string, access: 'all' | 'groups') =>
  owner.query(
    `INSERT INTO users (tenant_id, idp_subject, email, display_name, role_id, unit_access)
     SELECT tenant_id, $3, $3 || '@onb.test', $3, id, $4 FROM roles WHERE tenant_id = $1 AND name = $2`,
    [t, role, sub, access],
  );

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  valkey = new Redis(inject('valkeyUrl'));
  for (const t of [T, O]) {
    await owner.query('INSERT INTO tenants (id, name, unit_limit) VALUES ($1, $2, 10)', [t, t === T ? 'Эхлэл ХХК' : 'Өөр']);
    await owner.query(`INSERT INTO roles (tenant_id, builtin, name) VALUES ($1, 'owner', 'Эзэн'), ($1, NULL, 'Харагч')`, [t]);
    await owner.query(`INSERT INTO tenant_modules (tenant_id, module) VALUES ($1, 'alerts') ON CONFLICT DO NOTHING`, [t]);
  }
  await owner.query(
    `INSERT INTO role_permissions (tenant_id, role_id, permission)
     SELECT r.tenant_id, r.id, p::app.permission FROM roles r, unnest($2::text[]) p WHERE r.builtin = 'owner' AND r.tenant_id = ANY($1)`,
    [[T, O], [...PERMISSIONS]],
  );
  await addUser(T, 'Эзэн', 'onb-boss', 'all');
  await addUser(O, 'Эзэн', 'onb-other', 'all');
  api = await startApp();
  noStores = await startApp({ VALKEY_URL: 'redis://127.0.0.1:1', CLICKHOUSE_URL: 'http://127.0.0.1:1' });
}, 60_000);
afterAll(async () => {
  await api.close();
  await noStores.close();
  await valkey.del(stateKey(T, UNIT));
  await valkey.quit();
  for (const table of ['alert_rules', 'geofences', 'drivers', 'devices', 'units', 'audit_log', 'users', 'roles'])
    await owner.query(`DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`, [[T, O]]).catch(() => undefined);
  await owner.end();
});

describe('GET /v1/onboarding', () => {
  it('шинэ байгууллага: юу ч хийгдээгүй', async () => {
    expect(await steps(boss)).toEqual({ units: false, devices: false, data: false, users: false, geofences: false, alert_rules: false, drivers: false });
  });

  it('алхам бүр бодит өгөгдлөөр хаагдана', async () => {
    await owner.query(`INSERT INTO units (id, tenant_id, name) VALUES ($1, $2, 'Эхний машин')`, [UNIT, T]);
    expect(await steps(boss)).toMatchObject({ units: true, devices: false, data: false });
    await owner.query(`INSERT INTO devices (tenant_id, unit_id, device_identifier) VALUES ($1, $2, 'ONB-0001')`, [T, UNIT]);
    expect(await steps(boss)).toMatchObject({ devices: true, data: false });
    await valkey.hset(stateKey(T, UNIT), { seen_ms: String(Date.now()) });
    await addUser(T, 'Харагч', 'onb-viewer', 'all');
    await owner.query(`INSERT INTO drivers (tenant_id, name) VALUES ($1, 'Бат')`, [T]);
    await owner.query(
      `INSERT INTO geofences (tenant_id, name, kind, geometry, radius_m) VALUES ($1, 'Агуулах', 'circle', ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326), 100)`,
      [T],
    );
    expect(await steps(boss)).toEqual({ units: true, devices: true, data: true, users: true, geofences: true, alert_rules: false, drivers: true });
  });

  it('төлөв уншигдахгүй бол «хийгдээгүй» биш, тодорхойгүй', async () => {
    expect(await steps(boss, noStores)).toMatchObject({ devices: true, data: null });
  });

  it('тохируулах эрхгүй бол хоосон; харах машингүй бол машин байгааг мэдэхгүй', async () => {
    expect(await steps(viewer)).toEqual({});
    await addUser(T, 'Эзэн', 'onb-groups', 'groups');
    expect(await steps(groupsOnly)).toMatchObject({ units: false, devices: false, data: false });
  });

  it('модуль унтарсан бол анхааруулгын алхам гарахгүй; өөр байгууллагынх тоологдохгүй', async () => {
    await owner.query(`DELETE FROM tenant_modules WHERE tenant_id = $1 AND module = 'alerts'`, [O]);
    expect(await steps(stranger)).toEqual({ units: false, devices: false, data: false, users: false, drivers: false });
    expect((await api.get('/v1/onboarding')).statusCode).toBe(401);
  });
});
