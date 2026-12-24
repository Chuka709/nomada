// POST /v1/units/batch (M06, M08): машин, төхөөрөмжийг файлаас бүртгэх — таних дүрэм, дахин оруулахад давхардахгүй,
// validate_only юу ч бичихгүй, мөр бүрийн алдаа, өөр tenant-ийн танигч, бүлгийн эрх, машины хязгаар.
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [small, medium] = buildSeed() as [TenantSeed, TenantSeed, ...TenantSeed[]];
const T = small.tenant.id;
const PREFIX = 'it-batch-';
const imei = (n: number): string => `8611111111${String(n).padStart(5, '0')}`;
const sim = (n: number): string => `8997600000${String(n).padStart(9, '0')}`;

let api: TestApp;
let owner: Pool;
const user = (login: string) => {
  const u = small.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const boss = user('owner');

interface Ok {
  data: { result: string; id: string | null }[];
  units_left: number;
}
interface Bad {
  errors: { index: number; field: string; message: string }[];
}
const text = (r: { json(): unknown }): string => JSON.stringify(r.json());
const send = async (items: object[], validate_only = false, as = boss) =>
  api.post('/v1/units/batch', as, { items, validate_only });
const good = async (items: object[], validate = false): Promise<Ok> => {
  const res = await send(items, validate);
  expect(res.statusCode, text(res)).toBe(200);
  return res.json() as Ok;
};
const errorsOf = async (items: object[], as = boss): Promise<[number, string][]> => {
  // Шалгах ба бичих горим ижил алдаа өгнө.
  const [dry, real] = [await send(items, true, as), await send(items, false, as)];
  expect(dry.statusCode, text(dry)).toBe(422);
  expect(real.statusCode).toBe(422);
  const e = (real.json() as Bad).errors.map((x): [number, string] => [x.index, x.message]);
  expect((dry.json() as Bad).errors.map((x) => [x.index, x.message])).toEqual(e);
  expect(await count()).toBe(0);
  return e;
};
const count = async (): Promise<number> =>
  (await owner.query('SELECT 1 FROM units WHERE name LIKE $1', [`${PREFIX}%`])).rowCount ?? 0;

const cleanup = async (): Promise<void> => {
  const mine = `(SELECT id FROM units WHERE name LIKE '${PREFIX}%')`;
  await owner.query(`DELETE FROM devices WHERE unit_id IN ${mine}`);
  await owner.query(`DELETE FROM units WHERE id IN ${mine}`);
};

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  api = await startApp();
}, 300_000);
beforeEach(cleanup);
afterAll(async () => {
  await cleanup();
  await api.close();
  await owner.end();
});

describe('POST /v1/units/batch', () => {
  it('шалгахад юу ч бичихгүй; бичихэд машин, бүлэг, төхөөрөмж, төлбөрийн сар; дахин оруулахад давхардахгүй', async () => {
    const group = small.groups[0];
    if (!group) throw new Error('seed бүлэггүй');
    const items = [
      {
        name: `${PREFIX}1`,
        external_id: `${PREFIX}e1`,
        plate_number: '7701 УБА',
        type: 'truck',
        year: 2020,
        capacity_kg: 20000,
        group_ids: [group.id],
        device: { device_identifier: imei(1), model_id: 'teltonika-fmb920', sim_phone: '99112233', sim_iccid: sim(1) },
      },
      { name: `${PREFIX}2`, device: { device_identifier: imei(2), protocol: 'gt06' } },
      { name: `${PREFIX}3` },
    ];
    const dry = await good(items, true);
    expect(dry.data).toEqual(items.map(() => ({ result: 'created', id: null })));
    expect(await count()).toBe(0);

    const real = await good(items);
    expect(real.data.map((d) => d.result)).toEqual(['created', 'created', 'created']);
    expect(real.units_left).toBe(dry.units_left);
    const { rows } = await owner.query(
      `SELECT u.name, u.type, u.ignition_sensor, u.capacity_kg, u.custom_fields, d.device_identifier, d.protocol, d.model,
              d.sim_iccid, (SELECT count(*)::int FROM unit_group_members m WHERE m.unit_id = u.id) AS groups,
              (SELECT count(*)::int FROM billing_unit_months b WHERE b.unit_id = u.id) AS months
         FROM units u LEFT JOIN devices d ON d.unit_id = u.id AND d.removed_at IS NULL
        WHERE u.name LIKE $1 ORDER BY u.name`,
      [`${PREFIX}%`],
    );
    const bare = { type: 'car', ignition_sensor: 'connected', capacity_kg: null, custom_fields: {}, groups: 0, months: 1 };
    expect(rows).toEqual([
      {
        ...bare,
        name: `${PREFIX}1`,
        type: 'truck',
        capacity_kg: 20000,
        groups: 1,
        device_identifier: imei(1),
        protocol: 'teltonika',
        model: 'FMB920',
        sim_iccid: sim(1),
      },
      { ...bare, name: `${PREFIX}2`, device_identifier: imei(2), protocol: 'gt06', model: null, sim_iccid: null },
      { ...bare, name: `${PREFIX}3`, device_identifier: null, protocol: null, model: null, sim_iccid: null },
    ]);

    // Gateway-ийн бүртгэл: төхөөрөмж бүр outbox-д орсон, шалгалтаас юу ч үлдээгүй.
    const outbox = await owner.query<{ message_key: string }>(
      'SELECT message_key FROM outbox WHERE message_key = ANY($1::text[]) ORDER BY message_key',
      [[imei(1), imei(2)]],
    );
    expect(outbox.rows.map((r) => r.message_key)).toEqual([imei(1), imei(2)]);

    // Код, дугаар (бичиглэл нь зөрсөн), нэрээр таньж, мэдээллийг өөрчлөхгүй; дутуу төхөөрөмжийг л нэмнэ.
    const again = await good([
      { ...items[0], name: 'өөр нэр' },
      { ...items[1], name: ` ${PREFIX.toUpperCase()}2 ` },
      { name: `${PREFIX}3`, device: { device_identifier: imei(3), protocol: 'h02' } },
    ]);
    expect(again.data.map((d) => d.result)).toEqual(['unchanged', 'unchanged', 'device_installed']);
    expect(again.data.map((d) => d.id)).toEqual(real.data.map((d) => d.id));
    expect((await good([{ name: 'x', plate_number: '7701-уба' }])).data[0]).toEqual({
      result: 'unchanged',
      id: real.data[0]?.id,
    });
    expect(await count()).toBe(3);
  });

  it('буруу мөр бүр дугаартайгаа; зөв мөр ч бичигдэхгүй', async () => {
    const d = (n: number, x: object = {}) => ({ device_identifier: imei(n), protocol: 'gt06', ...x });
    const e = await errorsOf([
      { name: `${PREFIX}ok` },
      { name: `${PREFIX}a`, plate_number: '7702 УБА', device: d(1, { sim_iccid: sim(1) }) },
      { name: `${PREFIX}b`, plate_number: '7702уба' },
      { name: `${PREFIX}c`, device: d(1) },
      { name: `${PREFIX}d`, device: d(2, { sim_iccid: sim(1) }) },
      { name: `${PREFIX}e`, custom_fields: { nope: 1 } },
      { name: `${PREFIX}f`, device: { device_identifier: imei(9), model_id: 'no-such' } },
      { name: `${PREFIX}g`, group_ids: [medium.groups[0]?.id] },
    ]);
    expect(e.map(([i]) => i)).toEqual([2, 3, 4, 5, 6, 7]);
    expect(e.map(([, m]) => m).join('|')).toMatch(/файлд давхардсан.*IMEI.*ICCID.*nope.*загварын санд алга.*бүлэг/);
    // Хэлбэрийн алдаа (схем) тусдаа, эхэнд.
    expect(await errorsOf([{ name: `${PREFIX}x`, device: { device_identifier: imei(1) } }])).toEqual([
      [0, 'device: төхөөрөмжийн загвар эсвэл протокол заавал'],
    ]);
  });

  it('өөр байгууллагын төхөөрөмж, SIM-тэй давхцал; машин дээрх өөр төхөөрөмжийг солихгүй', async () => {
    const other = medium.units[0];
    if (!other) throw new Error('seed машингүй');
    const { rows } = await owner.query<{ device_identifier: string; sim_iccid: string | null }>(
      'SELECT device_identifier, sim_iccid FROM devices WHERE unit_id = $1 AND removed_at IS NULL',
      [other.id],
    );
    const taken = rows[0];
    if (!taken) throw new Error('seed төхөөрөмжгүй');
    await owner.query('UPDATE devices SET sim_iccid = $2 WHERE device_identifier = $1', [taken.device_identifier, sim(7)]);
    try {
      const e = await errorsOf([
        { name: `${PREFIX}a`, device: { device_identifier: taken.device_identifier, protocol: 'gt06' } },
        { name: `${PREFIX}b`, device: { device_identifier: imei(4), protocol: 'gt06', sim_iccid: sim(7) } },
        { name: `${PREFIX}c`, device: { device_identifier: imei(5), protocol: 'gt06' } },
      ]);
      expect(e).toEqual([
        [0, 'device: ийм IMEI-тэй төхөөрөмж өөр машинд суурилуулсан байна'],
        [1, 'device: SIM (ICCID) өөр төхөөрөмжид бүртгэлтэй'],
      ]);
      expect(JSON.stringify(e)).not.toContain(other.id);
    } finally {
      await owner.query('UPDATE devices SET sim_iccid = $2 WHERE device_identifier = $1', [
        taken.device_identifier,
        taken.sim_iccid,
      ]);
    }
    await good([{ name: `${PREFIX}s`, device: { device_identifier: imei(6), protocol: 'gt06' } }]);
    const swap = await send([{ name: `${PREFIX}s`, device: { device_identifier: imei(7), protocol: 'gt06' } }]);
    expect(swap.statusCode).toBe(422);
    expect(text(swap)).toContain('Машины хуудаснаас солино уу');
  });

  it('таних дүрмийн зөрчил: архив, хэд хэдэн ижил дугаар, өөр код', async () => {
    const ins = (name: string, ext: string | null, plate: string | null) =>
      owner.query('INSERT INTO units (tenant_id, name, external_id, plate_number) VALUES ($1, $2, $3, $4)', [
        T,
        `${PREFIX}${name}`,
        ext,
        plate,
      ]);
    await ins('1', `${PREFIX}old`, null);
    await owner.query(
      `UPDATE units SET status = 'deleted', deleted_at = now(), archived_at = now() WHERE external_id = $1`,
      [`${PREFIX}old`],
    );
    await ins('2', null, '7703 УБА');
    await ins('3', null, '7703УБА');
    await ins('4', `${PREFIX}k`, '7704 УБА');
    const res = await send([
      { name: `${PREFIX}n1`, external_id: `${PREFIX}old` },
      { name: `${PREFIX}n2`, plate_number: '7703 УБА' },
      { name: `${PREFIX}n3`, external_id: `${PREFIX}z`, plate_number: '7704 УБА' },
    ]);
    expect(res.statusCode).toBe(422);
    const m = (res.json() as Bad).errors.map((x) => x.message);
    expect(m).toEqual([
      expect.stringContaining('архивт'),
      expect.stringContaining('хэд хэдэн'),
      expect.stringContaining(`${PREFIX}k`),
    ]);
  });

  it('эрх: units.configure-гүй → 403; бүлгийн эрхтэй хүн бүлэггүй, харагдахгүй машинтай ижил дугаар → алдаа', async () => {
    expect((await send([{ name: `${PREFIX}x` }], true, user('dispatcher'))).statusCode).toBe(403);
    const { rows } = await owner.query<{ id: string }>(
      `INSERT INTO roles (tenant_id, name) VALUES ($1, 'it-batch') RETURNING id`,
      [T],
    );
    const role = rows[0]?.id;
    const who = user('dispatcher');
    const old = await owner.query<{ role_id: string; unit_access: string }>(
      'SELECT role_id, unit_access FROM users WHERE tenant_id = $1 AND id = $2',
      [T, who.id],
    );
    await owner.query(
      `INSERT INTO role_permissions (tenant_id, role_id, permission) VALUES ($1, $2, 'units.configure'), ($1, $2, 'positions.view')`,
      [T, role],
    );
    await owner.query(
      `UPDATE users SET role_id = $3, unit_access = 'groups' WHERE tenant_id = $1 AND id = $2`,
      [T, who.id, role],
    );
    const hidden = small.groups[0];
    try {
      expect(await errorsOf([{ name: `${PREFIX}x` }], who)).toEqual([[0, expect.stringContaining('бүлгээр')]]);
      expect(await errorsOf([{ name: `${PREFIX}x`, group_ids: [hidden?.id] }], who)).toEqual([
        [0, 'group_ids: үл мэдэгдэх эсвэл эрхгүй бүлэг'],
      ]);
      await owner.query('INSERT INTO user_unit_groups (tenant_id, user_id, group_id) VALUES ($1, $2, $3)', [
        T,
        who.id,
        hidden?.id,
      ]);
      await owner.query(`INSERT INTO units (tenant_id, name, plate_number) VALUES ($1, 'it-hidden', '7706 УБА')`, [T]);
      expect(await errorsOf([{ name: `${PREFIX}x`, plate_number: '7706УБА', group_ids: [hidden?.id] }], who)).toEqual([
        [0, 'plate_number: танд харагдахгүй машинд бүртгэлтэй'],
      ]);
      const own = await send([{ name: `${PREFIX}x`, group_ids: [hidden?.id] }], false, who);
      expect(own.statusCode).toBe(200);
    } finally {
      await owner.query(`DELETE FROM units WHERE name = 'it-hidden'`);
      await owner.query('DELETE FROM user_unit_groups WHERE user_id = $1 AND group_id = $2', [who.id, hidden?.id]);
      await owner.query('UPDATE users SET role_id = $3, unit_access = $4 WHERE tenant_id = $1 AND id = $2', [
        T,
        who.id,
        old.rows[0]?.role_id,
        old.rows[0]?.unit_access,
      ]);
      await owner.query('DELETE FROM roles WHERE id = $1', [role]);
    }
  });

  it('машины хязгаар: шалгахад үлдсэн тоо, бичихэд 409, юу ч үүсэхгүй', async () => {
    const { units_left: left } = await good([{ name: `${PREFIX}1` }], true);
    const old = await owner.query<{ unit_limit: number }>('SELECT unit_limit FROM tenants WHERE id = $1', [T]);
    const limit = old.rows[0]?.unit_limit ?? 0;
    const items = [1, 2, 3].map((n) => ({
      name: `${PREFIX}${String(n)}`,
      device: { device_identifier: imei(n), protocol: 'gt06' },
    }));
    await owner.query('UPDATE tenants SET unit_limit = $2 WHERE id = $1', [T, limit - left + 2]);
    try {
      expect(await good(items, true)).toMatchObject({ units_left: 2, data: [{}, {}, {}] });
      const res = await send(items);
      expect(res.statusCode).toBe(409);
      expect(text(res)).toContain('хязгаарт');
      expect(await count()).toBe(0);
      expect((await good(items.slice(0, 2))).data).toHaveLength(2);
      // Бүртгэлтэйг дахин оруулахад хязгаар саад болохгүй.
      expect((await good(items.slice(0, 2))).data.map((d) => d.result)).toEqual(['unchanged', 'unchanged']);
    } finally {
      await owner.query('UPDATE tenants SET unit_limit = $2 WHERE id = $1', [T, limit]);
    }
  });

  it('зэрэг хоёр удаа илгээхэд нэг л удаа үүснэ', async () => {
    const items = [{ name: `${PREFIX}z`, plate_number: '7705 УБА' }];
    const both = await Promise.all([good(items), good(items)]);
    expect(both.map((r) => r.data[0]?.result).sort()).toEqual(['created', 'unchanged']);
    expect(await count()).toBe(1);
  });
});
