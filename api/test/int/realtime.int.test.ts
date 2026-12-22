// POST /v1/realtime/token: бүх unit-ийн эрхтэй → tenant-ийн суваг; бүлгийн эрхтэй → олгосон бүлгийн суваг (ADR-0011).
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

  it('purpose=alerts → хэн ч бай зөвхөн өөрийн анхааруулгын суваг (ADR-0019)', async () => {
    for (const login of ['dispatcher', 'viewer']) {
      const u = user(medium, login);
      const res = await api.post('/v1/realtime/token', u, { purpose: 'alerts' });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { token: string; channels: string[] };
      expect(body.channels).toEqual([`alerts:${medium.tenant.id}:${u.id}`]);
      const { payload } = await jwtVerify(body.token, new TextEncoder().encode(CENTRIFUGO_SECRET));
      expect(payload['channels']).toEqual(body.channels);
    }
    expect((await api.post('/v1/realtime/token', user(medium, 'viewer'), { purpose: 'x' })).statusCode).toBe(400);
  });

  it('бүлгийн эрхтэй хэрэглэгч → зөвхөн олгосон бүлгийн суваг (ADR-0011), tenant-ийн суваг үгүй', async () => {
    for (const t of [small, medium]) {
      const v = user(t, 'viewer');
      const res = await api.post('/v1/realtime/token', v);
      expect(res.statusCode).toBe(200);
      const body = res.json() as { token: string; channels: string[] };
      const expected = v.groupIds.map((g) => `groups:${t.tenant.id}:${g}`);
      expect(body.channels).toEqual(expected);
      const { payload } = await jwtVerify(body.token, new TextEncoder().encode(CENTRIFUGO_SECRET));
      expect(payload['channels']).toEqual(expected);
    }
  });

  it('өвөг нь олгогдсон дэд бүлгийг хасна; өөр tenant-ийн бүлэг орохгүй', async () => {
    const v = user(small, 'viewer');
    const root = v.groupIds[0];
    // Дэд бүлэг үүсгэж олгоно — өвгийн суваг аль хэдийн агуулна.
    const child = '019b76e9-ffff-7fff-8fff-00000000c0de';
    await owner.query(`INSERT INTO unit_groups (id, tenant_id, parent_id, name) VALUES ($1, $2, $3, 'test-child')`, [
      child,
      small.tenant.id,
      root,
    ]);
    await owner.query(`INSERT INTO user_unit_groups (tenant_id, user_id, group_id) VALUES ($1, $2, $3)`, [
      small.tenant.id,
      v.id,
      child,
    ]);
    try {
      const body = (await api.post('/v1/realtime/token', v)).json() as { channels: string[] };
      expect(body.channels).toEqual([`groups:${small.tenant.id}:${root}`]);
      expect(body.channels.every((c) => c.startsWith(`groups:${small.tenant.id}:`))).toBe(true);
    } finally {
      await owner.query(`DELETE FROM user_unit_groups WHERE group_id = $1`, [child]);
      await owner.query(`DELETE FROM unit_groups WHERE id = $1`, [child]);
    }
  });

  it('бүлэг олгогдоогүй бүлгийн эрхтэй хэрэглэгч → 403', async () => {
    const v = user(medium, 'viewer');
    const grants = await owner.query<{ group_id: string }>(
      `DELETE FROM user_unit_groups WHERE user_id = $1 RETURNING group_id`,
      [v.id],
    );
    try {
      expect((await api.post('/v1/realtime/token', v)).statusCode).toBe(403);
    } finally {
      for (const g of grants.rows) {
        await owner.query(`INSERT INTO user_unit_groups (tenant_id, user_id, group_id) VALUES ($1, $2, $3)`, [
          medium.tenant.id,
          v.id,
          g.group_id,
        ]);
      }
    }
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
