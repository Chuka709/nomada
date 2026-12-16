// /v1/device-models (M08 загварын сан): нэвтэрсэн хэн ч уншина, протоколоор шүүнэ, tenant-ээс үл хамаарна.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [small, medium] = buildSeed() as [TenantSeed, TenantSeed, ...TenantSeed[]];

let owner: Pool;
let app: TestApp;

const user = (t: TenantSeed, login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};

interface Model {
  id: string;
  protocol: string;
  port: number;
  commands: Record<string, string>;
  param_names: Record<string, string>;
  status: string;
}

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  app = await startApp();
}, 120_000);

afterAll(async () => {
  await app.close();
  await owner.end();
});

describe('/v1/device-models', () => {
  it('viewer ч уншина; өөр tenant-д ижил жагсаалт', async () => {
    const a = await app.get('/v1/device-models', user(small, 'viewer'));
    expect(a.statusCode).toBe(200);
    const { data } = a.json() as { data: Model[] };
    expect(data.length).toBeGreaterThanOrEqual(11);
    expect(data.every((m) => m.status === 'active')).toBe(true);
    const b = (await app.get('/v1/device-models', user(medium, 'owner'))).json() as { data: Model[] };
    expect(b.data.map((m) => m.id)).toEqual(data.map((m) => m.id));
  });

  it('протоколоор шүүнэ; нэгийг авна; деприкейт загвар зөвхөн include_deprecated-ээр', async () => {
    const { data } = (await app.get('/v1/device-models?protocol=gt06', user(small, 'owner'))).json() as { data: Model[] };
    expect(data.map((m) => m.id)).toContain('concox-gt06n');
    expect(data.every((m) => m.protocol === 'gt06')).toBe(true);

    const one = await app.get('/v1/device-models/teltonika-fmb920', user(small, 'owner'));
    expect(one.statusCode).toBe(200);
    expect(one.json()).toMatchObject({ protocol: 'teltonika', port: 5027, commands: { location: 'getgps' } });
    expect((one.json() as Model).param_names['239']).toBe('Ignition');

    await owner.query(`UPDATE catalog.device_models SET status = 'deprecated' WHERE id = 'coban-tk103b'`);
    try {
      const active = (await app.get('/v1/device-models', user(small, 'owner'))).json() as { data: Model[] };
      expect(active.data.map((m) => m.id)).not.toContain('coban-tk103b');
      const all = (await app.get('/v1/device-models?include_deprecated=true', user(small, 'owner'))).json() as {
        data: Model[];
      };
      expect(all.data.map((m) => m.id)).toContain('coban-tk103b');
    } finally {
      await owner.query(`UPDATE catalog.device_models SET status = 'active' WHERE id = 'coban-tk103b'`);
    }
  });

  it('байхгүй → 404; буруу id/query → 400; токенгүй → 401', async () => {
    expect((await app.get('/v1/device-models/nope-model', user(small, 'owner'))).statusCode).toBe(404);
    expect((await app.get('/v1/device-models/Bad_Id', user(small, 'owner'))).statusCode).toBe(400);
    expect((await app.get('/v1/device-models?protocol=GT06', user(small, 'owner'))).statusCode).toBe(400);
    expect((await app.get('/v1/device-models?foo=1', user(small, 'owner'))).statusCode).toBe(400);
    expect((await app.get('/v1/device-models')).statusCode).toBe(401);
  });
});
