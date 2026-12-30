// /v1/units/{unit_id}/devices (M08 бүртгэл, солих): ACL, эрх, давтагдашгүй танигч (tenant даяар),
// солих (replace), салгах, түүх, device.registry outbox-д бичигдэх.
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

interface Device {
  id: string;
  model_id?: string | null;
  device_identifier: string;
  protocol: string;
  removed_at: string | null;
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

const path = (u: SeedUnit): string => `/v1/units/${u.id}/devices`;
const imei = (n: number): string => `86000000000${String(n).padStart(4, '0')}`;

describe('/v1/units/{unit_id}/devices', () => {
  it('seed-ийн идэвхтэй төхөөрөмж жагсаалтад', async () => {
    const res = await app.get(path(unit(small, 0)), user(small, 'owner'));
    expect(res.statusCode).toBe(200);
    const { data, timezone } = res.json() as { data: Device[]; timezone: string };
    expect(data.filter((d) => d.removed_at === null)).toHaveLength(1);
    expect(timezone).toMatch(/^Asia\//);
  });

  it('идэвхтэй төхөөрөмжтэй машинд replace-гүй → 409; replace → хуучин нь салж түүхэнд үлдэнэ', async () => {
    const u = unit(small, 1);
    const body = { device_identifier: imei(1), protocol: 'gt06', model: 'GT06N' };
    expect((await app.post(path(u), user(small, 'owner'), body)).statusCode).toBe(409);
    const res = await app.post(path(u), user(small, 'owner'), { ...body, replace: true });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ device_identifier: imei(1), protocol: 'gt06', removed_at: null });
    const { data } = (await app.get(path(u), user(small, 'owner'))).json() as { data: Device[] };
    expect(data[0]).toMatchObject({ device_identifier: imei(1), removed_at: null });
    expect(data.slice(1).every((d) => d.removed_at !== null)).toBe(true);
    // Gateway-ийн бүртгэл: outbox-д шинэ IMEI-ийн entry, хуучны tombstone.
    const { rows } = await owner.query<{ n: string }>(
      `SELECT count(*) AS n FROM outbox WHERE topic = 'device.registry' AND message_key = $1`,
      [imei(1)],
    );
    expect(Number(rows[0]?.n)).toBeGreaterThan(0);
  });

  it('ижил танигч өөр tenant-ийн машинд → 409 (tenant задруулахгүй)', async () => {
    const res = await app.post(path(unit(medium, 1)), user(medium, 'owner'), {
      device_identifier: imei(1),
      protocol: 'gt06',
      replace: true,
    });
    expect(res.statusCode).toBe(409);
    expect(JSON.stringify(res.json())).not.toContain(small.tenant.id);
  });

  it('салгах → 204, дахин салгах → 404; салгасан танигчийг дахин суурилуулж болно', async () => {
    const u = unit(small, 2);
    const created = (await app.post(path(u), user(small, 'owner'), {
      device_identifier: imei(2),
      protocol: 'teltonika',
      replace: true,
    })).json() as Device;
    expect((await app.delete(`${path(u)}/${created.id}`, user(small, 'owner'))).statusCode).toBe(204);
    expect((await app.delete(`${path(u)}/${created.id}`, user(small, 'owner'))).statusCode).toBe(404);
    const again = await app.post(path(u), user(small, 'owner'), { device_identifier: imei(2), protocol: 'teltonika' });
    expect(again.statusCode).toBe(201);
  });

  it('SIM: ICCID цэвэрлэгдэнэ; PATCH өгсөн талбарыг л солино, null арилгана; давхардсан ICCID → 409', async () => {
    const [u, v] = [unit(small, 6), unit(small, 7)];
    const res = await app.post(path(u), user(small, 'owner'), {
      device_identifier: imei(5),
      protocol: 'teltonika',
      sim_iccid: '8997 6012 3456 7890 12f',
      sim_operator: 'Mobicom',
      replace: true,
    });
    expect(res.statusCode).toBe(201);
    const dev = res.json() as Device & { sim_iccid: string | null; sim_operator: string | null; model: string | null };
    expect(dev).toMatchObject({ sim_iccid: '899760123456789012F', sim_operator: 'Mobicom' });

    const url = `${path(u)}/${dev.id}`;
    const patched = await app.patch(url, user(small, 'owner'), { sim_operator: 'Unitel', model: null });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({ sim_operator: 'Unitel', model: null, sim_iccid: '899760123456789012F' });

    // Өөр машины төхөөрөмжид ижил ICCID → 409 (POST ба PATCH).
    const other = await app.post(path(v), user(small, 'owner'), {
      device_identifier: imei(6),
      protocol: 'gt06',
      sim_iccid: '899760123456789012F',
      replace: true,
    });
    expect(other.statusCode).toBe(409);
    expect((other.json() as { detail: string }).detail).toContain('SIM');
    // RFC 9457 (OpenAPI Problem): тогтвортой code, trace_id, problem+json.
    expect(other.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(other.json()).toMatchObject({ status: 409, code: 'conflict', trace_id: expect.any(String) as string });
    // ADR-0033: `detail` хүсэлтийн хэлээр, `code` хэвээр.
    const inRussian = await app.post(
      path(v), user(small, 'owner'), { device_identifier: imei(6), protocol: 'gt06', sim_iccid: '899760123456789012F', replace: true },
      { 'accept-language': 'ru' },
    );
    expect(inRussian.json()).toMatchObject({ status: 409, code: 'conflict', detail: 'эта SIM (ICCID) зарегистрирована за другим устройством' });
    const v2 = (await app.post(path(v), user(small, 'owner'), {
      device_identifier: imei(6),
      protocol: 'gt06',
      replace: true,
    })).json() as Device;
    expect((await app.patch(`${path(v)}/${v2.id}`, user(small, 'owner'), { sim_iccid: '899760123456789012F' })).statusCode).toBe(409);

    // Өөр машины URL-ээр, буруу ICCID, хоосон body → 404/400; салгасан → 404.
    expect((await app.patch(`${path(v)}/${dev.id}`, user(small, 'owner'), { sim_operator: 'x' })).statusCode).toBe(404);
    expect((await app.patch(url, user(small, 'owner'), { sim_iccid: '1234' })).statusCode).toBe(400);
    expect((await app.patch(url, user(small, 'owner'), {})).statusCode).toBe(400);
    expect((await app.patch(url, user(small, 'viewer'), { sim_operator: 'x' })).statusCode).toBe(403);
    expect((await app.delete(url, user(small, 'owner'))).statusCode).toBe(204);
    expect((await app.patch(url, user(small, 'owner'), { sim_operator: 'x' })).statusCode).toBe(404);
    // Seed-ийн машин бүрт идэвхтэй төхөөрөмж үлдэнэ (seed.int.test дахин тоолдог — сан хуваалцана).
    expect((await app.post(path(u), user(small, 'owner'), { device_identifier: imei(7), protocol: 'gt06' })).statusCode).toBe(
      201,
    );
  });

  it('model_id: протокол ба нэрийг загвараас; зөрүүтэй протокол, байхгүй загвар → 400; PATCH протокол таарах', async () => {
    const u = unit(small, 8);
    const res = await app.post(path(u), user(small, 'owner'), {
      device_identifier: imei(8),
      model_id: 'teltonika-fmb920',
      replace: true,
    });
    expect(res.statusCode).toBe(201);
    const dev = res.json() as Device;
    expect(dev).toMatchObject({ protocol: 'teltonika', model: 'FMB920', model_id: 'teltonika-fmb920' });

    const bad = [
      { device_identifier: imei(9), model_id: 'teltonika-fmb920', protocol: 'gt06', replace: true },
      { device_identifier: imei(9), model_id: 'no-such-model', replace: true },
      { device_identifier: imei(9), replace: true },
    ];
    for (const b of bad) expect((await app.post(path(u), user(small, 'owner'), b)).statusCode).toBe(400);

    const url = `${path(u)}/${dev.id}`;
    expect((await app.patch(url, user(small, 'owner'), { model_id: 'concox-gt06n' })).statusCode).toBe(400);
    const ok = await app.patch(url, user(small, 'owner'), { model_id: 'teltonika-fmc130' });
    expect(ok.json()).toMatchObject({ model_id: 'teltonika-fmc130', protocol: 'teltonika' });
    expect((await app.patch(url, user(small, 'owner'), { model_id: null })).json()).toMatchObject({ model_id: null });
  });

  it('өөр tenant-ийн машин → 404; viewer → 403; буруу body → 400', async () => {
    expect((await app.get(path(unit(medium, 0)), user(small, 'owner'))).statusCode).toBe(404);
    expect(
      (await app.post(path(unit(medium, 0)), user(small, 'owner'), { device_identifier: imei(3), protocol: 'gt06' }))
        .statusCode,
    ).toBe(404);
    expect((await app.get(path(unit(small, 0)), user(small, 'viewer'))).statusCode).toBe(403);
    const bad = [
      { device_identifier: 'x', protocol: 'gt06' },
      { device_identifier: imei(4), protocol: 'unknown' },
      { device_identifier: imei(4), protocol: 'gt06', tenant_id: medium.tenant.id },
    ];
    for (const b of bad) {
      expect((await app.post(path(unit(small, 3)), user(small, 'owner'), b)).statusCode).toBe(400);
    }
  });
});
