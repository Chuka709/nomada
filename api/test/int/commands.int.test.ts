// /v1/units/{unit_id}/commands (M08 GPRS команд, ADR-0015): эрх, ACL, загварын сангаас текст, нэг идэвхтэй
// команд, цуцлах, минутын хязгаар. Outbox-ийн байтыг db/postgres/tests/device_commands.sql шалгана.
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
// Seed-д төхөөрөмжтэй машинууд (replace нь идэвхтэй төхөөрөмжийн тоог өөрчлөхгүй — seed.int тоолдог).
const withDevice = (t: TenantSeed, fromEnd: number): SeedUnit => {
  const list = t.units.filter((u) => u.status === 'active' && t.devices.some((d) => d.unitId === u.id));
  const u = list[list.length - 1 - fromEnd];
  if (!u) throw new Error('seed-д төхөөрөмжтэй машин дутуу');
  return u;
};
const teltonikaUnit = (): SeedUnit => withDevice(small, 0);
const gt06Unit = (): SeedUnit => withDevice(small, 1);

interface Command {
  id: string;
  command: string;
  text: string;
  status: string;
  device_identifier: string;
  created_by: string;
  expires_at: string;
  created_at: string;
}

const path = (u: SeedUnit): string => `/v1/units/${u.id}/commands`;

async function install(u: SeedUnit, imei: string, modelId: string): Promise<void> {
  const res = await app.post(`/v1/units/${u.id}/devices`, user(small, 'owner'), {
    device_identifier: imei,
    model_id: modelId,
    replace: true,
  });
  expect(res.statusCode).toBe(201);
}

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  app = await startApp();
  await install(teltonikaUnit(), '864900000000018', 'teltonika-fmb920');
  await install(gt06Unit(), '864900000000019', 'concox-gt06n');
}, 120_000);

afterAll(async () => {
  await app.close();
  await owner.end();
});

describe('/v1/units/{unit_id}/commands', () => {
  it('байршил асуух → queued, текст загварын сангаас; дараагийн команд 409; цуцлаад дахин илгээнэ', async () => {
    const u = teltonikaUnit();
    const o = user(small, 'owner');
    const res = await app.post(path(u), o, { command: 'location' });
    expect(res.statusCode).toBe(201);
    const c = res.json() as Command;
    expect(c).toMatchObject({
      command: 'location',
      text: 'getgps',
      status: 'queued',
      device_identifier: '864900000000018',
      created_by: o.id,
    });
    const ttl = Date.parse(c.expires_at) - Date.parse(c.created_at);
    expect(Math.abs(ttl - 86_400_000)).toBeLessThan(5_000);

    expect((await app.post(path(u), o, { command: 'version' })).statusCode).toBe(409);

    const list = (await app.get(path(u), o)).json() as { data: Command[] };
    expect(list.data[0]).toMatchObject({ id: c.id, status: 'queued' });

    expect((await app.delete(`${path(u)}/${c.id}`, o)).statusCode).toBe(204);
    expect((await app.delete(`${path(u)}/${c.id}`, o)).statusCode).toBe(409);
    const after = (await app.get(path(u), o)).json() as { data: Command[] };
    expect(after.data[0]).toMatchObject({ id: c.id, status: 'cancelled' });

    const again = await app.post(path(u), o, { command: 'version', ttl_seconds: 600 });
    expect(again.statusCode).toBe(201);
    expect((again.json() as Command).text).toBe('getver');
  });

  it('минутад 6-аас олон команд → 429', async () => {
    const u = teltonikaUnit();
    const o = user(small, 'owner');
    // Өмнөх тестээс 2 мөр (нэг нь идэвхтэй). Цуцлаад шинээр илгээж 6 хүргэнэ.
    for (let i = 0; i < 4; i++) {
      const { data } = (await app.get(path(u), o)).json() as { data: Command[] };
      const open = data.find((d) => d.status === 'queued');
      if (open) expect((await app.delete(`${path(u)}/${open.id}`, o)).statusCode).toBe(204);
      expect((await app.post(path(u), o, { command: 'info' })).statusCode).toBe(201);
    }
    const { data } = (await app.get(path(u), o)).json() as { data: Command[] };
    const open = data.find((d) => d.status === 'queued');
    if (open) await app.delete(`${path(u)}/${open.id}`, o);
    expect((await app.post(path(u), o, { command: 'info' })).statusCode).toBe(429);
  });

  it('загвар командыг дэмжихгүй / буруу хүсэлт → 400', async () => {
    const o = user(small, 'owner');
    const gt06 = gt06Unit();
    expect((await app.post(path(gt06), o, { command: 'info' })).statusCode).toBe(400);
    expect((await app.post(path(gt06), o, { command: 'reboot' })).statusCode).toBe(400);
    expect((await app.post(path(gt06), o, { command: 'location', ttl_seconds: 10 })).statusCode).toBe(400);
    expect((await app.post(path(gt06), o, { command: 'location', text: 'RESET#' })).statusCode).toBe(400);
    const ok = await app.post(path(gt06), o, { command: 'location' });
    expect(ok.statusCode).toBe(201);
    expect((ok.json() as Command).text).toBe('WHERE#');
  });

  it('эрхгүй → 403, өөр tenant-ийн машин → 404', async () => {
    const u = teltonikaUnit();
    expect((await app.post(path(u), user(small, 'dispatcher'), { command: 'location' })).statusCode).toBe(403);
    expect((await app.get(path(u), user(small, 'viewer'))).statusCode).toBe(403);
    expect((await app.get(path(u), user(medium, 'owner'))).statusCode).toBe(404);
    expect((await app.post(path(u), user(medium, 'owner'), { command: 'location' })).statusCode).toBe(404);
    const other = unit(medium, 0);
    expect((await app.delete(`${path(other)}/00000000-0000-4000-8000-000000000000`, user(small, 'owner'))).statusCode)
      .toBe(404);
  });
});
