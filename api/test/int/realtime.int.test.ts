// POST /v1/realtime/token: зөвхөн өөрийн tenant-ийн суваг, зөвхөн бүх unit-ийг харах эрхтэй хэрэглэгчид.
import { jwtVerify } from 'jose';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { CENTRIFUGO_SECRET, startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [small, medium] = buildSeed() as [TenantSeed, TenantSeed, ...TenantSeed[]];

let api: TestApp;
let owner: Pool;

const user = (t: TenantSeed, login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  api = await startApp();
});

afterAll(async () => {
  await api.close();
  await owner.end();
});

describe('POST /v1/realtime/token', () => {
  it('диспетчер (бүх unit) → зөвхөн өөрийн tenant-ийн суваг, sub = хэрэглэгчийн ID', async () => {
    for (const t of [small, medium]) {
      const d = user(t, 'dispatcher');
      const res = await api.post('/v1/realtime/token', d);
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      const body = res.json() as { token: string; channels: string[]; url: string };
      expect(body.channels).toEqual([`units:${t.tenant.id}`]);
      expect(body.url).toMatch(/^wss?:\/\//);
      const { payload } = await jwtVerify(body.token, new TextEncoder().encode(CENTRIFUGO_SECRET));
      expect(payload.sub).toBe(d.id);
      expect(payload['channels']).toEqual([`units:${t.tenant.id}`]);
    }
  });

  it('бүлгийн эрхтэй хэрэглэгч (tenant-ийн бүх машины суваг) → 403', async () => {
    expect((await api.post('/v1/realtime/token', user(small, 'viewer'))).statusCode).toBe(403);
  });

  it('positions.view эрхгүй → 403, token-гүй → 401', async () => {
    const d = user(small, 'dispatcher');
    await owner.query(`DELETE FROM role_permissions WHERE role_id = $1 AND permission = 'positions.view'`, [d.roleId]);
    try {
      expect((await api.post('/v1/realtime/token', d)).statusCode).toBe(403);
    } finally {
      await owner.query(
        `INSERT INTO role_permissions (tenant_id, role_id, permission) VALUES ($1, $2, 'positions.view')`,
        [small.tenant.id, d.roleId],
      );
    }
    expect((await api.post('/v1/realtime/token')).statusCode).toBe(401);
  });
});
