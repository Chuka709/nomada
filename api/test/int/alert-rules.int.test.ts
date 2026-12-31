// /v1/alert-rules (M02, ADR-0019): CRUD, хувилбар, архив, бүлгийн хязгаартай хэрэглэгч, ашиглагдаж буй геозон/бүлэг,
// түүхээр турших (ClickHouse).
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type SeedUnit, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const t = buildSeed().find((s) => s.groups.length > 2) as TenantSeed;
const NIL = '00000000-0000-4000-8000-000000000000';
const PATH = '/v1/alert-rules';

let api: TestApp;
let chDown: TestApp;
let owner: Pool;
const user = (login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const boss = user('owner');
const limited = user('viewer');

interface Rule {
  id: string;
  name: string;
  version: number;
  enabled: boolean;
  can_edit: boolean;
  conditions: unknown[];
  scope: { all: boolean; unit_ids: string[]; group_ids: string[] };
}
interface Preview {
  thresholds: { kind: string; condition: number | null; current: number; options: { value: number; alerts: number }[] } | null;
  units_total: number;
  units_checked: number;
  units_without_ignition: number;
  units_without_sensor: number;
  alerts_total: number;
  units: { unit_id: string; alerts: number }[];
  examples: { unit_id: string; ended_at: string | null; max_speed_kmh: number | null }[];
}
const logic = {
  match: 'all',
  conditions: [{ type: 'speed', over_kmh: 80 }] as unknown[],
  scope: { all: true } as Record<string, unknown>,
  schedule: null as unknown,
  min_duration_s: 30,
  cooldown_s: 0,
};
const rule = (x: Record<string, unknown> = {}) => ({ name: 'Хурд', severity: 'warning', ...logic, ...x });
const make = async (x: Record<string, unknown> = {}, who = boss): Promise<Rule> => {
  const r = await api.post(PATH, who, rule(x));
  expect(r.statusCode, JSON.stringify(r.json())).toBe(201);
  return r.json() as Rule;
};
const list = async (who = boss): Promise<Rule[]> => ((await api.get(PATH, who)).json() as { data: Rule[] }).data;

/** `viewer`-ийн харах / харахгүй машин. */
let seen: SeedUnit;
let hidden: SeedUnit;
let rootGroup: string;
let otherGroup: string;

async function ch(sql: string): Promise<void> {
  const res = await fetch(`${inject('clickhouseUrl')}/?database=gps`, {
    method: 'POST',
    body: sql,
    headers: { 'X-ClickHouse-User': 'gps', 'X-ClickHouse-Key': 'gps_ch_test' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(await res.text());
}

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  api = await startApp();
  chDown = await startApp({ CLICKHOUSE_URL: 'http://127.0.0.1:1' });
  // Бүлгээр хязгаарлагдсан, дүрэм засах эрхтэй хэрэглэгч.
  await owner.query('UPDATE users SET role_id = (SELECT role_id FROM users WHERE id = $1) WHERE id = $2', [boss.id, limited.id]);
  const mine = ((await api.get('/v1/units?limit=1000&fields=id', limited)).json() as { data: { id: string }[] }).data;
  const ids = new Set(mine.map((u) => u.id));
  const alive = t.units.filter((u) => u.status === 'active');
  seen = alive.find((u) => ids.has(u.id)) as SeedUnit;
  hidden = alive.find((u) => !ids.has(u.id)) as SeedUnit;
  const groups = ((await api.get('/v1/groups?limit=1000', limited)).json() as { data: { id: string }[] }).data;
  rootGroup = groups[0]?.id ?? '';
  otherGroup = t.groups.find((g) => !groups.some((x) => x.id === g.id))?.id ?? '';
  expect([seen, hidden, rootGroup, otherGroup].every(Boolean)).toBe(true);

  const base = Math.floor(Date.now() / 60_000) * 60_000 - 3_600_000;
  const at = (s: number): string => new Date(base + s * 1000).toISOString().replace('T', ' ').replace('Z', '');
  const row = (u: string, s: number, speed: number, quality = 'OK'): string =>
    `('${t.tenant.id}', '${u}', '${at(s)}', '${at(s)}', 'ok', 'teltonika', '019b0000-0000-7000-8000-${String(s).padStart(12, '0')}', 0, true, 47.9, 106.9, ${String(speed)}, 0, true, true, '${quality}')`;
  await ch(`INSERT INTO positions (tenant_id, unit_id, device_time, server_time, device_time_status, protocol, packet_id,
      record_index, has_position, latitude, longitude, speed_kmh, course_deg, valid, ignition, quality) VALUES
    ${[row(seen.id, 0, 90), row(seen.id, 40, 95), row(seen.id, 41, 300, 'JUMP'), row(seen.id, 60, 40)].join(',')},
    ${[row(hidden.id, 0, 90), row(hidden.id, 40, 99)].join(',')}`);
}, 300_000);
const clean = async (): Promise<void> => {
  await owner.query('DELETE FROM alert_rule_versions');
  await owner.query('DELETE FROM alert_rules');
};
beforeEach(clean);
afterAll(async () => {
  await clean();
  await owner.query(`UPDATE users u SET role_id = r.id FROM roles r WHERE u.id = $1 AND r.tenant_id = u.tenant_id AND r.builtin = 'viewer'`, [limited.id]);
  await api.close();
  await chDown.close();
  await owner.end();
});

describe('/v1/alert-rules', () => {
  it('арга хэмжээний алхам: анхны утга хоосон, хадгалах, засах, бүртгэл', async () => {
    expect(await make()).toMatchObject({ steps: [] });
    const made = await make({ name: 'Алхамтай', steps: [' Жолоочид залгах ', 'Шалтгааныг бичих'] });
    expect(made).toMatchObject({ steps: ['Жолоочид залгах', 'Шалтгааныг бичих'] });
    const patch = (version: number, x: object) => api.patch(`${PATH}/${made.id}`, boss, { version, ...x });
    expect((await patch(1, { enabled: false })).json()).toMatchObject({ steps: ['Жолоочид залгах', 'Шалтгааныг бичих'] });
    for (const steps of [[''], ['а', ' а '], ['а\nб'], ['х'.repeat(201)], Array.from({ length: 11 }, (_, i) => String(i)), null]) {
      expect((await patch(2, { steps })).statusCode).toBe(400);
    }
    expect((await patch(2, { steps: ['Жолоочид залгах'] })).json()).toMatchObject({ steps: ['Жолоочид залгах'], version: 3 });
    const log = await owner.query<{ s: unknown }>(
      `SELECT changes->'steps' AS s FROM audit_log WHERE object_id = $1 AND changes ? 'steps' ORDER BY id`, [made.id]);
    expect(log.rows.map((r) => r.s)).toEqual([
      expect.objectContaining({ new: ['Жолоочид залгах', 'Шалтгааныг бичих'] }),
      { old: ['Жолоочид залгах', 'Шалтгааныг бичих'], new: ['Жолоочид залгах'] },
    ]);
  });

  it('өөрийн текст: хадгалах, засах, арилгах, түүх, бүртгэл', async () => {
    expect(await make()).toMatchObject({ message: null });
    const made = await make({ name: 'Текст', message: ' {unit}: {speed} км/ц ' });
    expect(made).toMatchObject({ message: '{unit}: {speed} км/ц' });
    const patch = (version: number, x: object) => api.patch(`${PATH}/${made.id}`, boss, { version, ...x });
    expect((await patch(1, { enabled: false })).json()).toMatchObject({ message: '{unit}: {speed} км/ц', version: 2 });
    expect((await patch(2, { message: '{address}' })).statusCode).toBe(400);
    expect((await patch(2, { message: null })).json()).toMatchObject({ message: null, version: 3 });
    const { rows } = await owner.query<{ m: string | null }>(
      `SELECT rule->>'message' AS m FROM alert_rule_versions WHERE rule_id = $1 ORDER BY version`, [made.id]);
    expect(rows.map((r) => r.m)).toEqual(['{unit}: {speed} км/ц', '{unit}: {speed} км/ц', null]);
    const log = await owner.query<{ changes: unknown }>(
      `SELECT changes FROM audit_log WHERE object_id = $1 AND changes ? 'message' ORDER BY id`, [made.id]);
    expect(log.rows.at(-1)?.changes).toMatchObject({ message: { old: '{unit}: {speed} км/ц' } });
  });
  it('үүсгэх → засах → архивлах; хувилбар бүр түүхэнд', async () => {
    const zone = t.geofences[0]?.id;
    const made = await make({
      conditions: [{ type: 'geofence', state: 'inside', geofence_ids: [zone] }, { type: 'ignition', on: true }],
      scope: { all: false, unit_ids: [hidden.id, seen.id, seen.id], group_ids: [rootGroup] },
      schedule: [{ days: [7, 1, 1], from: '22:00', to: '06:00' }],
    });
    expect(made).toMatchObject({
      version: 1,
      enabled: true,
      can_edit: true,
      conditions: [
        { type: 'geofence', state: 'inside', geofence_ids: [zone], geofence_group_ids: [] },
        { type: 'ignition', on: true },
      ],
      scope: { all: false, unit_ids: [hidden.id, seen.id].sort(), group_ids: [rootGroup] },
      schedule: [{ days: [1, 7], from: '22:00', to: '06:00' }],
    });
    const path = `${PATH}/${made.id}`;
    const off = await api.patch(path, boss, { version: 1, enabled: false });
    // Бусад талбар, холбоос хэвээр.
    expect(off.json()).toMatchObject({ version: 2, enabled: false, conditions: made.conditions, scope: made.scope });
    expect((await api.patch(path, boss, { version: 1, name: 'хуучин' })).statusCode).toBe(409);
    const all = await api.patch(path, boss, { version: 2, scope: { all: true } });
    expect(all.json()).toMatchObject({ version: 3, scope: { all: true, unit_ids: [], group_ids: [] } });

    expect((await api.delete(path, boss)).statusCode).toBe(204);
    expect(await list()).toEqual([]);
    expect((await api.patch(path, boss, { version: 4, enabled: true })).statusCode).toBe(404);
    const h = await owner.query<{ version: number; archived: boolean; changed_by: string; on: string }>(
      `SELECT version, archived, changed_by::text, rule->>'enabled' AS on FROM alert_rule_versions ORDER BY version`,
    );
    expect(h.rows.map((r) => [r.version, r.archived, r.on])).toEqual([
      [1, false, 'true'],
      [2, false, 'false'],
      [3, false, 'false'],
      [4, true, 'false'],
    ]);
    expect(new Set(h.rows.map((r) => r.changed_by))).toEqual(new Set([boss.id]));
  });

  it('буруу оролт 400, давхардсан нэр 409, байхгүй холбоос 422', async () => {
    const bad = [
      { conditions: [] },
      { conditions: [{ type: 'speed', over_kmh: 0 }] },
      { conditions: [{ type: 'speed', over_kmh: 80 }, { type: 'speed', over_kmh: 90 }] },
      { conditions: [{ type: 'geofence', state: 'inside' }] },
      { conditions: [{ type: 'nope' }] },
      { conditions: [{ type: 'offline', moving_min: 1, stopped_min: 60 }] },
      { scope: { all: false } },
      { scope: { all: true, unit_ids: [seen.id] } },
      { schedule: [] },
      { schedule: [{ days: [8], from: '08:00', to: '18:00' }] },
      { schedule: [{ days: [1], from: '8:00', to: '18:00' }] },
      { min_duration_s: 86_401 },
      { name: ' ' },
      { extra: 1 },
    ];
    for (const x of bad) expect((await api.post(PATH, boss, rule(x))).statusCode, JSON.stringify(x)).toBe(400);
    await make();
    expect((await api.post(PATH, boss, rule({ name: 'хурд' }))).statusCode).toBe(409);
    for (const x of [
      { scope: { all: false, unit_ids: [NIL] } },
      { scope: { all: false, group_ids: [NIL] } },
      { conditions: [{ type: 'geofence', state: 'inside', geofence_ids: [NIL] }] },
      { conditions: [{ type: 'geofence', state: 'inside', geofence_group_ids: [NIL] }] },
    ]) {
      expect((await api.post(PATH, boss, rule({ name: 'x', ...x }))).statusCode, JSON.stringify(x)).toBe(422);
    }
    expect(await list()).toHaveLength(1);
  });

  it('SOS, тэжээл, холболт: утгагүй хослол 422, засахад ч', async () => {
    const offline = { type: 'offline', moving_min: 10, stopped_min: 60 };
    for (const x of [
      { conditions: [{ type: 'sos' }] }, // үндсэн дүрэмд 30 сек хугацаатай
      { conditions: [{ type: 'power_cut' }], min_duration_s: 0, cooldown_s: 60 },
      { conditions: [offline, { type: 'moving' }], min_duration_s: 0 },
      { conditions: [offline], min_duration_s: 0, schedule: [{ days: [1], from: '08:00', to: '18:00' }] },
    ]) {
      expect((await api.post(PATH, boss, rule(x))).statusCode, JSON.stringify(x)).toBe(422);
      expect((await api.post(`${PATH}/preview`, boss, { ...logic, ...x })).statusCode).toBe(422);
    }
    const sos = await make({ conditions: [{ type: 'sos' }, { type: 'power_cut' }], match: 'any', min_duration_s: 0 });
    expect((await api.patch(`${PATH}/${sos.id}`, boss, { version: 1, cooldown_s: 60 })).statusCode).toBe(422);
    await make({ name: 'холболт', conditions: [offline], min_duration_s: 0, cooldown_s: 600 });
    await make({ name: 'чирэх', conditions: [{ type: 'towing' }] });
    expect(await list()).toHaveLength(3);
  });

  it('бүлгээр хязгаарлагдсан хэрэглэгч: зөвхөн өөрийн машинд; далд машиныг мэдэхгүй', async () => {
    const everyone = await make({ name: 'бүгд' });
    const mixed = await make({ name: 'холимог', scope: { all: false, unit_ids: [seen.id, hidden.id], group_ids: [otherGroup] } });
    await make({ name: 'далд', scope: { all: false, unit_ids: [hidden.id] } });
    const mine = await make({ name: 'минийх', scope: { all: false, unit_ids: [seen.id], group_ids: [rootGroup] } }, limited);

    const got = new Map((await list(limited)).map((r) => [r.name, r]));
    expect([...got.keys()].sort()).toEqual(['бүгд', 'минийх', 'холимог']);
    expect(got.get('бүгд')?.can_edit).toBe(false);
    expect(got.get('холимог')).toMatchObject({ can_edit: false, scope: { all: false, unit_ids: [seen.id], group_ids: [] } });
    expect(got.get('минийх')?.can_edit).toBe(true);

    for (const id of [everyone.id, mixed.id]) {
      expect((await api.patch(`${PATH}/${id}`, limited, { version: 1, enabled: false })).statusCode).toBe(403);
      expect((await api.delete(`${PATH}/${id}`, limited)).statusCode).toBe(403);
    }
    for (const scope of [{ all: true }, { all: false, unit_ids: [hidden.id] }, { all: false, group_ids: [otherGroup] }]) {
      expect((await api.post(PATH, limited, rule({ name: 'x', scope }))).statusCode).toBe(422);
      expect((await api.patch(`${PATH}/${mine.id}`, limited, { version: 1, scope })).statusCode).toBe(422);
      expect((await api.post(`${PATH}/preview`, limited, { ...logic, scope })).statusCode).toBe(422);
    }
  });

  it('ачаалал: хязгаараас хэтрүүлж нэмэх, асаах, өргөтгөхгүй; багасгах, унтраах нь болно', async () => {
    const one = { all: false, unit_ids: [seen.id] };
    const load = async (who = boss) => ((await api.get(PATH, who)).json() as { load: { cost: number; limit: number } | null }).load;
    const setLimit = (n: number | null) => owner.query('UPDATE tenants SET rule_cost_limit = $2 WHERE id = $1', [t.tenant.id, n]);
    const all = await make({ name: 'бүгд' });
    const units = (all as Rule & { cost: number }).cost;
    expect(units).toBeGreaterThan(2);
    try {
      expect(await load()).toMatchObject({ cost: units });
      expect(await load(limited)).toBeNull();
      expect((await list(limited)).map((r) => (r as Rule & { cost: unknown }).cost)).toEqual([null]);

      await setLimit(units + 1);
      const small = await make({ name: 'нэг', scope: one });
      expect(await load()).toEqual({ cost: units + 1, limit: units + 1 });
      const refused = await api.post(PATH, boss, rule({ name: 'илүү', scope: one }));
      expect(refused.statusCode).toBe(409);
      expect((refused.json() as { detail: string }).detail).toContain(`хязгаар ${String(units + 1)}`);
      const theirs = await api.post(PATH, limited, rule({ name: 'илүү', scope: one }));
      expect(theirs.statusCode).toBe(409);
      expect((theirs.json() as { detail: string }).detail).not.toMatch(/\d/);
      expect(await list()).toHaveLength(2);

      const off = await make({ name: 'унтраалттай', scope: one, enabled: false });
      expect((await api.patch(`${PATH}/${off.id}`, boss, { version: 1, enabled: true })).statusCode).toBe(409);
      expect((await api.patch(`${PATH}/${small.id}`, boss, { version: 1, scope: { all: true } })).statusCode).toBe(409);
      expect((await list()).find((r) => r.id === small.id)).toMatchObject({ version: 1, scope: { all: false } });

      // Аль хэдийн давсан: нэр солих, багасгах, унтраах болно.
      await setLimit(1);
      expect((await api.patch(`${PATH}/${small.id}`, boss, { version: 1, name: 'шинэ нэр' })).statusCode).toBe(200);
      expect((await api.patch(`${PATH}/${all.id}`, boss, { version: 1, scope: { all: false, unit_ids: [seen.id, hidden.id] } })).statusCode).toBe(200);
      expect((await api.patch(`${PATH}/${all.id}`, boss, { version: 2, enabled: false })).statusCode).toBe(200);
      expect(await load()).toEqual({ cost: 1, limit: 1 });
    } finally {
      await setLimit(null);
    }
  });

  it('дүрэмд ашиглагдаж буй геозон, бүлгийг устгахгүй; архивласны дараа болно', async () => {
    const z = (await api.post('/v1/geofences', boss, {
      name: 'int дүрэм',
      kind: 'circle',
      geometry: { type: 'Point', coordinates: [106.9, 47.9] },
      radius_m: 100,
    })).json() as { id: string };
    const g = (await api.post('/v1/geofence-groups', boss, { name: 'int дүрэм' })).json() as { id: string };
    const ug = (await api.post('/v1/groups', boss, { name: 'int дүрэм' })).json() as { id: string };
    const r = await make({
      conditions: [{ type: 'geofence', state: 'outside', geofence_ids: [z.id], geofence_group_ids: [g.id] }],
      scope: { all: false, group_ids: [ug.id] },
    });
    const paths = [`/v1/geofences/${z.id}`, `/v1/geofence-groups/${g.id}`, `/v1/groups/${ug.id}`];
    for (const p of paths) {
      const res = await api.delete(p, boss);
      expect(res.statusCode, p).toBe(409);
      expect((res.json() as { detail: string }).detail).toContain('дүрэмд ашиглагдаж байна');
    }
    await api.delete(`${PATH}/${r.id}`, boss);
    for (const p of paths) expect((await api.delete(p, boss)).statusCode, p).toBe(204);
  });

  it('эрх: диспетчер харна; засах эрхгүй бол 403', async () => {
    const r = await make();
    await owner.query(`UPDATE users u SET role_id = r.id FROM roles r WHERE u.id = $1 AND r.tenant_id = u.tenant_id AND r.builtin = 'viewer'`, [limited.id]);
    try {
      expect((await list(limited)).map((x) => x.can_edit)).toEqual([false]);
      expect((await api.post(PATH, limited, rule())).statusCode).toBe(403);
      expect((await api.post(`${PATH}/preview`, limited, logic)).statusCode).toBe(403);
      expect((await api.delete(`${PATH}/${r.id}`, limited)).statusCode).toBe(403);
    } finally {
      await owner.query('UPDATE users SET role_id = (SELECT role_id FROM users WHERE id = $1) WHERE id = $2', [boss.id, limited.id]);
    }
  });
});

describe('/v1/alert-rules/preview', () => {
  const run = async (x: Record<string, unknown>, who = boss): Promise<Preview> => {
    const r = await api.post(`${PATH}/preview`, who, { ...logic, ...x });
    expect(r.statusCode, JSON.stringify(r.json())).toBe(200);
    return r.json() as Preview;
  };
  const both = { all: false, unit_ids: ['', ''] };

  it('машин тус бүрийн тоо; чанаргүй цэг тооцогдохгүй; юу ч хадгалахгүй', async () => {
    both.unit_ids = [seen.id, hidden.id];
    const r = await run({ scope: both });
    expect(r).toMatchObject({ units_total: 2, units_checked: 2, alerts_total: 2 });
    const mine = r.examples.find((e) => e.unit_id === seen.id);
    expect(mine?.max_speed_kmh).toBe(95);
    expect(mine?.ended_at).not.toBeNull();
    expect(r.examples.find((e) => e.unit_id === hidden.id)?.ended_at).toBeNull();
    expect((await run({ scope: both, conditions: [{ type: 'speed', over_kmh: 97 }], min_duration_s: 0 })).alerts_total).toBe(1);
    expect(await list()).toEqual([]);
  });

  it('ойролцоох хязгаар бүрийн тоо нь тэр хязгаараар туршсантай ижил', async () => {
    const speed = (over_kmh: number): Record<string, unknown> => ({ scope: both, conditions: [{ type: 'speed', over_kmh }], min_duration_s: 0 });
    const r = await run(speed(80));
    expect(r.thresholds).toMatchObject({ kind: 'speed', condition: 0, current: 80 });
    expect(r.thresholds?.options.map((o) => o.value)).toEqual([60, 70, 80, 90, 100]);
    for (const o of r.thresholds?.options ?? []) expect((await run(speed(o.value))).alerts_total, String(o.value)).toBe(o.alerts);
    expect(r.thresholds?.options.at(-1)?.alerts).toBeLessThan(r.alerts_total);
  });

  it('хязгаарлагдсан хэрэглэгчийн бүлэгт далд машин орохгүй; мэдрэгчгүй машинд асаалт ажиллахгүй', async () => {
    const r = await run({ scope: { all: false, group_ids: [rootGroup] } }, limited);
    expect(r.units.map((u) => u.unit_id)).toEqual([seen.id]);
    const on = { conditions: [{ type: 'speed', over_kmh: 80 }, { type: 'ignition', on: true }], scope: both };
    await owner.query(`UPDATE units SET ignition_sensor = 'none' WHERE id = $1`, [seen.id]);
    try {
      const x = await run(on);
      expect(x).toMatchObject({ units_without_ignition: 1, alerts_total: 1 });
    } finally {
      await owner.query('UPDATE units SET ignition_sensor = DEFAULT WHERE id = $1', [seen.id]);
    }
  });

  it('SOS (байршилгүй бичлэгээс ч), тэжээл, холболт тасралт', async () => {
    const base = Math.floor(Date.now() / 60_000) * 60_000 - 3_000_000;
    // Өөр тестийн файл энэ машинд саяхны цэг оруулсан байж болно (файлын дараалал тогтмол биш).
    await ch(`DELETE FROM positions WHERE tenant_id = '${t.tenant.id}' AND unit_id = '${seen.id}' AND device_time >= '${new Date(base).toISOString().replace('T', ' ').replace('Z', '')}'`);
    const row = (s: number, fix: boolean, power: number, alarm: string): string => {
      const at = new Date(base + s * 1000).toISOString().replace('T', ' ').replace('Z', '');
      return `('${t.tenant.id}', '${seen.id}', '${at}', '${at}', 'ok', 'teltonika', '019b0000-0000-7000-8001-${String(s).padStart(12, '0')}', 0,
        ${String(fix)}, ${fix ? '47.9, 106.9, 0' : '0, 0, NULL'}, ${String(fix)}, false, '${fix ? 'OK' : 'NO_POSITION'}', map('power', ${power.toFixed(2)}), map('alarm', '${alarm}'))`;
    };
    await ch(`INSERT INTO positions (tenant_id, unit_id, device_time, server_time, device_time_status, protocol, packet_id,
      record_index, has_position, latitude, longitude, speed_kmh, valid, ignition, quality, params_float, params_str) VALUES
      ${[row(0, true, 12.4, ''), row(60, true, 0.3, ''), row(90, false, 0.3, 'sos'), row(120, true, 12.4, '')].join(',')}`);
    const scope = { all: false, unit_ids: [seen.id] };
    const urgent = { scope, min_duration_s: 0 };
    const power = await run({ ...urgent, conditions: [{ type: 'power_cut' }] });
    expect(power.alerts_total).toBe(1);
    expect(power.examples[0]).toMatchObject({ started_at: new Date(base + 60_000).toISOString() });
    const sos = await run({ ...urgent, conditions: [{ type: 'sos' }] });
    expect(sos.alerts_total).toBe(1);
    expect(sos.examples[0]).toMatchObject({ started_at: new Date(base + 90_000).toISOString(), lat: 47.9, lon: 106.9 });
    const off = await run({ ...urgent, conditions: [{ type: 'offline', moving_min: 10, stopped_min: 30 }] });
    expect(off.examples[0]).toMatchObject({ started_at: new Date(base + 120_000).toISOString(), ended_at: null });
  });

  it('GPS дохио алдсан: NO_FIX, 0/0 бичлэг; байршил агуулаагүй мессеж биш', async () => {
    const base = Math.floor(Date.now() / 60_000) * 60_000 - 3_000_000;
    const time = (s: number): string => new Date(base + s * 1000).toISOString().replace('T', ' ').replace('Z', '');
    await ch(`DELETE FROM positions WHERE tenant_id = '${t.tenant.id}' AND unit_id = '${seen.id}' AND device_time >= '${time(0)}'`);
    const row = (s: number, quality: string): string =>
      `('${t.tenant.id}', '${seen.id}', '${time(s)}', '${time(s)}', 'ok', 'teltonika', '019b0000-0000-7000-8003-${String(s).padStart(12, '0')}', 0,
        ${String(quality !== 'NO_POSITION')}, ${quality === 'OUT_OF_RANGE' || quality === 'NO_POSITION' ? '0, 0' : '47.9, 106.9'}, 0, ${String(quality === 'OK')}, true, '${quality}')`;
    const rows = [[0, 'OK'], [30, 'NO_POSITION'], [60, 'NO_FIX'], [300, 'OUT_OF_RANGE'], [600, 'NO_FIX'], [700, 'OK']] as const;
    await ch(`INSERT INTO positions (tenant_id, unit_id, device_time, server_time, device_time_status, protocol, packet_id,
      record_index, has_position, latitude, longitude, speed_kmh, valid, ignition, quality) VALUES ${rows.map(([s, q]) => row(s, q)).join(',')}`);
    const lost = { scope: { all: false, unit_ids: [seen.id] }, conditions: [{ type: 'gps_lost' }], min_duration_s: 300 };
    const r = await run(lost);
    expect(r.alerts_total).toBe(1);
    expect(r.examples[0]).toMatchObject({
      started_at: new Date(base + 60_000).toISOString(),
      ended_at: new Date(base + 700_000).toISOString(),
      lat: 47.9,
    });
    expect((await run({ ...lost, min_duration_s: 900 })).alerts_total).toBe(0);
  });

  it('мэдрэгчийн хязгаар: машин бүрийн өөрийн тохируулгаар; нэрс харагдах машинаас', async () => {
    const base = Math.floor(Date.now() / 60_000) * 60_000 - 600_000;
    const stamp = (s: number): string => new Date(base + s * 1000).toISOString().replace('T', ' ').replace('Z', '');
    await ch(`DELETE FROM positions WHERE tenant_id = '${t.tenant.id}' AND unit_id = '${seen.id}' AND device_time >= '${stamp(0)}'`);
    // Нэрэнд хашилт, таб, урвуу зураас байж болно.
    const odd = `v"'\\\t]`;
    const lit = `v"\\'\\\\\\t]`;
    const row = (s: number, fix: boolean, params: string): string =>
      `('${t.tenant.id}', '${seen.id}', '${stamp(s)}', '${stamp(s)}', 'ok', 'teltonika', '019b0000-0000-7000-8002-${String(s).padStart(12, '0')}', 0,
        ${String(fix)}, ${fix ? '47.9, 106.9, 0' : '0, 0, NULL'}, ${String(fix)}, true, '${fix ? 'OK' : 'NO_POSITION'}', ${params})`;
    await ch(`INSERT INTO positions (tenant_id, unit_id, device_time, server_time, device_time_status, protocol, packet_id,
      record_index, has_position, latitude, longitude, speed_kmh, valid, ignition, quality, params_float, params_int) VALUES
      ${[
        row(0, true, `map('${lit}', 28.1), map()`),
        row(60, false, `map(), map('${lit}', 21)`),
        row(120, true, 'map(), map()'),
        row(180, true, `map('${lit}', 28), map()`),
      ].join(',')}`);
    const sensor = async (unit: string, name: string, unitOfMeasure: string, factor: number) => {
      const r = await api.post(`/v1/units/${unit}/sensors`, boss, {
        name, kind: 'voltage', unit: unitOfMeasure, sources: [{ param: odd, factor }], calibrations: [{}],
      });
      expect(r.statusCode, JSON.stringify(r.json())).toBe(201);
    };
    await sensor(seen.id, 'Хүчдэл', 'мВ', 1000);
    await sensor(hidden.id, 'ХҮЧДЭЛ', 'В', 1);
    try {
      const low = { type: 'sensor', name: 'хүчдэл', op: 'below', value: 22_000 };
      const scope = { all: false, unit_ids: [seen.id] };
      const r = await run({ scope, conditions: [low], min_duration_s: 0 });
      expect(r).toMatchObject({ units_checked: 1, units_without_sensor: 0, alerts_total: 1 });
      expect(r.examples[0]).toMatchObject({
        started_at: new Date(base + 60_000).toISOString(),
        ended_at: new Date(base + 180_000).toISOString(),
      });
      expect(await run({ scope, conditions: [{ ...low, name: 'Өөр' }] })).toMatchObject({
        units_checked: 0, units_without_sensor: 1, alerts_total: 0,
      });

      const names = async (who: typeof boss) =>
        ((await api.get(`${PATH}/sensors`, who)).json() as { data: { name: string }[] }).data.filter((s) => /хүчдэл/i.test(s.name));
      expect(await names(boss)).toMatchObject([{ kind: 'voltage', units_of_measure: ['В', 'мВ'], unit_count: 2 }]);
      expect(await names(limited)).toEqual([{ name: 'Хүчдэл', kind: 'voltage', units_of_measure: ['мВ'], unit_count: 1 }]);

      // Нэг мэдрэгчийг хоёр тийш хязгаарлаж болно, нэг тийш давхардуулахгүй.
      const range = { match: 'any', conditions: [low, { ...low, op: 'above', value: 30_000 }] };
      expect((await make(range)).conditions).toEqual(range.conditions);
      const twice = await api.post(PATH, boss, rule({ name: 'Давхар', conditions: [low, { ...low, name: 'ХҮЧДЭЛ' }] }));
      expect(twice.statusCode).toBe(400);
      const [o] = (await owner.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM outbox WHERE topic = 'unit.sensors' AND tenant_id = $1 AND payload IS NOT NULL`, [t.tenant.id],
      )).rows;
      expect(o?.n).toBeGreaterThanOrEqual(2);
    } finally {
      await owner.query('DELETE FROM unit_sensors WHERE unit_id = ANY($1)', [[seen.id, hidden.id]]);
    }
  });

  it('байхгүй геозон 422, ClickHouse унтарвал 503', async () => {
    const zone = { conditions: [{ type: 'geofence', state: 'inside', geofence_ids: [NIL] }] };
    expect((await api.post(`${PATH}/preview`, boss, { ...logic, ...zone })).statusCode).toBe(422);
    expect((await chDown.post(`${PATH}/preview`, boss, logic)).statusCode).toBe(503);
  });

  it('нэг байгууллагын зэрэг хоёр дахь туршилт 429; эхнийх дууссаны дараа дахин болно', async () => {
    // Хариугаа барьж байдаг ClickHouse: эхний туршилт түүнийг хүлээж байх хооронд хоёр дахийг илгээнэ.
    const held: ServerResponse[] = [];
    const slow = createServer((_, res) => held.push(res));
    await new Promise<void>((resolve) => slow.listen(0, '127.0.0.1', resolve));
    const app = await startApp({ CLICKHOUSE_URL: `http://127.0.0.1:${String((slow.address() as AddressInfo).port)}` });
    try {
      const first = app.post(`${PATH}/preview`, boss, logic);
      await vi.waitFor(() => {
        expect(held).toHaveLength(1);
      }, 5_000);
      expect((await app.post(`${PATH}/preview`, boss, logic)).statusCode).toBe(429);
      held[0]?.end();
      expect((await first).json()).toMatchObject({ units_checked: 0, alerts_total: 0 });

      const again = app.post(`${PATH}/preview`, boss, logic);
      await vi.waitFor(() => {
        expect(held).toHaveLength(2);
      }, 5_000);
      held[1]?.end();
      expect((await again).statusCode).toBe(200);
    } finally {
      slow.closeAllConnections();
      slow.close();
      await app.close();
    }
  });
});
