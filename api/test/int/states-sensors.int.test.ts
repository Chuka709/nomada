// UnitState.sensors (M05, ADR-0025 §3): тохиргоо PostgreSQL-ээс, утга Valkey-ээс; нэг машинд ClickHouse-оос нөхнө.
import Redis from 'iovalkey';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { paramsKey } from '../../src/state/state-store';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [small, medium] = buildSeed() as [TenantSeed, TenantSeed, ...TenantSeed[]];
const T = small.tenant.id;
const pick = (i: number): string => {
  const u = small.units.at(-1 - i);
  if (!u) throw new Error('seed-д машин дутуу');
  return u.id;
};
// live: Valkey-д бий; cold: зөвхөн ClickHouse-д; bare: мэдрэгчгүй.
const [live, cold, bare] = [pick(0), pick(1), pick(2)];
const ownerUser = (() => {
  const u = small.users.find((x) => x.email.startsWith('owner@'));
  if (!u) throw new Error('owner');
  return u;
})();

let api: TestApp;
let down: TestApp;
let pg: Pool;
let valkey: Redis;
const ids: Record<string, string> = {};
const now = Date.now();
const iso = (ms: number): string => new Date(ms).toISOString();

interface State {
  unit_id: string;
  sensors?: Record<string, { name: string; kind: string; value: number | null; unit: string | null; position: number; updated_at: string }>;
}

async function add(key: string, unit: string, s: { param: string; factor?: number; only?: boolean; show?: boolean; max?: number | null }): Promise<void> {
  const cal = [{ valid_from: null, valid_min: null, valid_max: s.max ?? null, table: [] }];
  const res = await pg.query<{ id: string }>(
    `INSERT INTO unit_sensors (tenant_id, unit_id, name, kind, unit, sources, only_ignition_on, calibrations, show, position)
     VALUES ($1, $2, $3, 'voltage', 'В', $4, $5, $6, $7, $8) RETURNING id::text AS id`,
    [T, unit, key, JSON.stringify([{ param: s.param, factor: s.factor ?? 1 }]), s.only ?? false, JSON.stringify(cal), s.show ?? true, Object.keys(ids).length],
  );
  ids[key] = res.rows[0]?.id ?? '';
}
const one = async (app: TestApp, unit: string): Promise<State> => (await app.get(`/v1/units/${unit}/state`, ownerUser)).json() as State;
const page = async (app: TestApp): Promise<State[]> =>
  ((await app.get('/v1/states?limit=1000', ownerUser)).json() as { data: State[] }).data;

beforeAll(async () => {
  pg = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(pg, seedOpts);
  valkey = new Redis(inject('valkeyUrl'));
  await add('power', live, { param: 'power', factor: 0.001 });
  await add('fuel', live, { param: 'fuel', only: true });
  await add('range', live, { param: 'temp', max: 100 });
  await add('hidden', live, { param: 'power', show: false });
  await add('silent', live, { param: 'never' });
  // Нэрийн тусгай тэмдэгт ClickHouse-ийн параметрт эвдрэхгүй.
  await add('cold', cold, { param: `io\\"'\t1` });
  await add('coldfuel', cold, { param: 'fuel', only: true });
  await valkey.hset(paramsKey(T, live), {
    '1power': `${String(now - 60_000)}:27960`,
    '1fuel': `${String(now - 120_000)}:42.5`,
    '0fuel': `${String(now - 30_000)}:0.0`,
    '1temp': `${String(now - 60_000)}:5000`,
  });
  // Өөр байгууллагын түлхүүр хэзээ ч уншигдахгүй.
  await valkey.hset(paramsKey(medium.tenant.id, live), { '1never': `${String(now)}:1` });
  const t = (ms: number): string => iso(ms).replace('T', ' ').replace('Z', '');
  const rows = [
    { ms: now - 600_000, ignition: true, params_float: { fuel: 30 }, params_int: { [`io\\"'\t1`]: 7 } },
    { ms: now - 300_000, ignition: true, params_float: { fuel: 31 }, params_int: { [`io\\"'\t1`]: 9 } },
    { ms: now - 200_000, ignition: false, params_float: { fuel: 0 }, params_int: {} },
  ].map(({ ms, ...r }) =>
    JSON.stringify({ tenant_id: T, unit_id: cold, device_time: t(ms), server_time: t(ms), has_position: false, latitude: 0, longitude: 0, valid: false, quality: 'NO_POSITION', ...r }),
  );
  const res = await fetch(`${inject('clickhouseUrl')}/?database=gps&query=${encodeURIComponent('INSERT INTO positions FORMAT JSONEachRow')}`, {
    method: 'POST',
    body: rows.join('\n'),
    headers: { 'X-ClickHouse-User': 'gps', 'X-ClickHouse-Key': 'gps_ch_test' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(await res.text());
  api = await startApp();
  down = await startApp({ VALKEY_URL: 'redis://127.0.0.1:1' });
}, 120_000);

afterAll(async () => {
  await pg.query('DELETE FROM unit_sensors WHERE id = ANY($1::uuid[])', [Object.values(ids)]);
  await valkey.del(paramsKey(T, live), paramsKey(medium.tenant.id, live));
  await api.close();
  await down.close();
  valkey.disconnect();
  await pg.end();
});

describe('UnitState.sensors', () => {
  it('утга бүр өөрийн цагтай; хүрээнээс гадуур null; нуусан, ирээгүй мэдрэгч орохгүй', async () => {
    const s = (await one(api, live)).sensors ?? {};
    expect(Object.values(s).map((x) => [x.name, x.value, x.updated_at])).toEqual([
      ['power', 27.96, iso(now - 60_000)],
      ['fuel', 42.5, iso(now - 120_000)],
      ['range', null, iso(now - 60_000)],
    ]);
    expect(s[ids.power ?? '']).toEqual({ name: 'power', kind: 'voltage', value: 27.96, unit: 'В', position: 0, updated_at: iso(now - 60_000) });
  });

  it('жагсаалт: ижил утга; мэдрэгчгүй машинд хоосон; Valkey-д хараахан бичигдээгүй бол талбар алга', async () => {
    const list = await page(api);
    const of = (id: string) => list.find((x) => x.unit_id === id);
    expect(of(live)?.sensors).toEqual((await one(api, live)).sensors);
    expect(of(bare)?.sensors).toEqual({});
    expect(of(cold)).not.toHaveProperty('sensors');
  });

  it('асаалтын утасгүй машинд унтраалттай үеийн утгыг хасахгүй', async () => {
    await pg.query(`UPDATE units SET ignition_sensor = 'none' WHERE id = $1`, [live]);
    try {
      expect((await one(api, live)).sensors?.[ids.fuel ?? '']).toMatchObject({ value: 0, updated_at: iso(now - 30_000) });
      expect((await page(api)).find((x) => x.unit_id === live)?.sensors?.[ids.fuel ?? '']?.value).toBe(0);
    } finally {
      await pg.query(`UPDATE units SET ignition_sensor = 'connected' WHERE id = $1`, [live]);
    }
  });

  it('нэг машин: Valkey-д алга эсвэл унтарсан бол ClickHouse-ийн сүүлийн утга', async () => {
    for (const app of [api, down]) {
      const s = (await one(app, cold)).sensors ?? {};
      expect(Object.values(s).map((x) => [x.name, x.value, x.updated_at])).toEqual([
        ['cold', 9, iso(now - 300_000)],
        ['coldfuel', 31, iso(now - 300_000)],
      ]);
    }
    // Мессеж ирдэг ч энэ параметр ирдэггүй бол түүх уншихгүй.
    await valkey.hset(paramsKey(T, cold), { '1gsm': `${String(now)}:3` });
    try {
      expect((await one(api, cold)).sensors).toEqual({});
    } finally {
      await valkey.del(paramsKey(T, cold));
    }
    expect((await page(down)).find((x) => x.unit_id === live)).not.toHaveProperty('sensors');
  });
});
