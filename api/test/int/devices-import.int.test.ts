// POST /v1/devices/import (M08 CSV): бүгд эсвэл юу ч үгүй, dry_run, replace, ACL, эрх, өөр tenant-ийн танигч 409.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type SeedUnit, type TenantSeed } from '../../src/seed/data';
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
const unit = (t: TenantSeed, i: number): SeedUnit => {
  const u = t.units[i];
  if (!u) throw new Error('seed-д машин дутуу');
  return u;
};
const imei = (n: number): string => `87000000000${String(n).padStart(4, '0')}`;

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  app = await startApp();
}, 120_000);

afterAll(async () => {
  await app.close();
  await owner.end();
});

async function activeOf(u: SeedUnit): Promise<string[]> {
  const { rows } = await owner.query<{ device_identifier: string }>(
    'SELECT device_identifier FROM devices WHERE unit_id = $1 AND removed_at IS NULL',
    [u.id],
  );
  return rows.map((r) => r.device_identifier);
}

interface Errors {
  errors: { line: number; field: string | null; message: string }[];
}

describe('POST /v1/devices/import', () => {
  it('replace-гүй мөр идэвхтэй машинд → 422, юу ч бичихгүй (бүгд эсвэл юу ч үгүй)', async () => {
    const [a, b] = [unit(small, 4), unit(small, 5)];
    const before = await activeOf(a);
    const csv = `unit_id,device_identifier,protocol,replace\n${a.id},${imei(1)},gt06,true\n${b.id},${imei(2)},gt06,\n`;
    const res = await app.post('/v1/devices/import', user(small, 'owner'), { csv });
    expect(res.statusCode).toBe(422);
    expect((res.json() as Errors).errors).toMatchObject([{ line: 3, field: 'replace' }]);
    expect(await activeOf(a)).toEqual(before);
  });

  it('dry_run → тоо, юу ч бичихгүй; дараа нь жинхэнэ → суурилуулна, хуучин нь салгагдана', async () => {
    const [a, b] = [unit(small, 4), unit(small, 5)];
    const csv = `unit_id,device_identifier,protocol,model,replace\n${a.id},${imei(1)},gt06,GT06N,true\n${b.id},${imei(2)},teltonika,,1\n`;
    const dry = await app.post('/v1/devices/import', user(small, 'owner'), { csv, dry_run: true });
    expect(dry.statusCode).toBe(200);
    expect(dry.json()).toEqual({ dry_run: true, installed: 2, replaced: 2 });
    expect(await activeOf(a)).not.toContain(imei(1));
    const res = await app.post('/v1/devices/import', user(small, 'owner'), { csv });
    expect(res.json()).toEqual({ dry_run: false, installed: 2, replaced: 2 });
    expect(await activeOf(a)).toEqual([imei(1)]);
    expect(await activeOf(b)).toEqual([imei(2)]);
  });

  it('өөр tenant-ийн машин → «олдсонгүй»; өөр tenant-д идэвхтэй танигч → 409, tenant задруулахгүй', async () => {
    const m = unit(medium, 4);
    const res = await app.post('/v1/devices/import', user(small, 'owner'), {
      csv: `unit_id,device_identifier,protocol,replace\n${m.id},${imei(3)},gt06,true\n`,
    });
    expect(res.statusCode).toBe(422);
    expect((res.json() as Errors).errors[0]).toMatchObject({ line: 2, field: 'unit_id', message: 'машин олдсонгүй' });

    // Олон мөрийн дундаас мөрийг заана (RLS DETAIL-ийг нуудаг — туршилтын INSERT-ээр хайна); dry_run ч илрүүлнэ.
    const [m5, m6] = [unit(medium, 5), unit(medium, 6)];
    const csv = `unit_id,device_identifier,protocol,replace\n${m.id},${imei(10)},gt06,true\n${m5.id},${imei(11)},gt06,true\n${m6.id},${imei(1)},gt06,true\n`;
    for (const dryRun of [true, false]) {
      const conflict = await app.post('/v1/devices/import', user(medium, 'owner'), { csv, dry_run: dryRun });
      expect(conflict.statusCode).toBe(409);
      expect((conflict.json() as Errors).errors[0]).toMatchObject({ line: 4, field: 'device_identifier' });
      expect(JSON.stringify(conflict.json())).not.toContain(small.tenant.id);
    }
    // Юу ч бичигдээгүй (туршилтын INSERT буцсан).
    expect(await activeOf(m)).not.toContain(imei(10));
  });

  it('model_id: протоколыг загвараас; хуучирсан/зөрүүтэй загвар → 422', async () => {
    const [a, b] = [unit(small, 9), unit(small, 10)];
    const bad = await app.post('/v1/devices/import', user(small, 'owner'), {
      csv: `unit_id,device_identifier,model_id,protocol,replace\n${a.id},${imei(20)},teltonika-fmb920,gt06,1\n${b.id},${imei(21)},nope-x,,1\n`,
    });
    expect(bad.statusCode).toBe(422);
    expect((bad.json() as Errors).errors.map((e) => [e.line, e.field])).toEqual([
      [2, 'model_id'],
      [3, 'model_id'],
    ]);
    const ok = await app.post('/v1/devices/import', user(small, 'owner'), {
      csv: `unit_id,device_identifier,model_id,replace\n${a.id},${imei(20)},concox-gt06n,1\n`,
    });
    expect(ok.json()).toEqual({ dry_run: false, installed: 1, replaced: 1 });
    const { rows } = await owner.query<{ protocol: string; model: string; model_id: string }>(
      'SELECT protocol, model, model_id FROM devices WHERE device_identifier = $1 AND removed_at IS NULL',
      [imei(20)],
    );
    expect(rows).toEqual([{ protocol: 'gt06', model: 'GT06N', model_id: 'concox-gt06n' }]);
  });

  it('viewer → 403; буруу body → 400', async () => {
    expect((await app.post('/v1/devices/import', user(small, 'viewer'), { csv: 'a\n1' })).statusCode).toBe(403);
    expect((await app.post('/v1/devices/import', user(small, 'owner'), { csv: '' })).statusCode).toBe(400);
    expect((await app.post('/v1/devices/import', user(small, 'owner'), { csv: 'a', extra: 1 })).statusCode).toBe(400);
  });
});
