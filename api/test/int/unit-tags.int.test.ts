// Машины шошго (M01, M06): бүртгэх, засах, импортлох, олон машинд нэмэх/хасах, шүүх. Ижил үг нэг бичлэгтэй.
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [small, medium] = buildSeed() as [TenantSeed, TenantSeed, ...TenantSeed[]];
const PREFIX = 'it-tags-';
interface Page {
  data: { id: string }[];
}
let api: TestApp;
let owner: Pool;

const user = (t: TenantSeed, login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const boss = user(small, 'owner');
const [a, b, c] = small.units.map((u) => u.id) as [string, string, string];
const tagsOf = async (id: string): Promise<string[]> =>
  ((await api.get(`/v1/units/${id}`, boss)).json() as { tags: string[] }).tags;
const put = (id: string, tags: string[]) => api.patch(`/v1/units/${id}`, boss, { tags });
const bulk = (body: object, u = boss) => api.post('/v1/units/tags', u, body);
const addHidden = async (): Promise<string> => {
  const r = await api.post('/v1/units', user(medium, 'owner'), { name: `${PREFIX}hidden` });
  expect(r.statusCode).toBe(201);
  return (r.json() as { id: string }).id;
};
const clean = async (): Promise<void> => {
  await owner.query(`DELETE FROM units WHERE name LIKE $1`, [`${PREFIX}%`]);
  await owner.query(`UPDATE units SET tags = '{}' WHERE tags <> '{}'`);
};

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  api = await startApp();
}, 300_000);
beforeEach(clean);
afterAll(async () => {
  await clean();
  await api.close();
  await owner.end();
});

describe('машины шошго', () => {
  it('засах: зай цэгцэрнэ, байгаа бичлэгийг авна, өөрийнхөө үсгийг засаж болно', async () => {
    expect(await tagsOf(a)).toEqual([]);
    const res = await put(a, ['  Хөргүүр   том ', 'Түрээс']);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ tags: ['Хөргүүр том', 'Түрээс'] });
    await put(b, ['хөргүүр ТОМ']);
    expect(await tagsOf(b)).toEqual(['Хөргүүр том']);
    await put(b, []);
    await put(a, ['ХӨРГҮҮР ТОМ']);
    expect(await tagsOf(a)).toEqual(['ХӨРГҮҮР ТОМ']);
    // Өөр талбар засахад шошго хэвээр.
    await api.patch(`/v1/units/${a}`, boss, { make: 'Howo' });
    expect(await tagsOf(a)).toEqual(['ХӨРГҮҮР ТОМ']);
  });

  it('буруу шошго → 400', async () => {
    for (const tags of [[''], ['  '], ['а'.repeat(31)], ['а,б'], ['а;б'], ['А', 'а'], Array.from({ length: 11 }, (_, i) => `t${String(i)}`)]) {
      expect((await put(a, tags)).statusCode, JSON.stringify(tags)).toBe(400);
    }
    expect(await tagsOf(a)).toEqual([]);
  });

  it('бүртгэх, импортлох: файл дотор ч нэг бичлэгтэй', async () => {
    await put(a, ['Хөргүүртэй']);
    const one = await api.post('/v1/units', boss, { name: `${PREFIX}1`, tags: ['хөргүүртэй', 'Шинэ'] });
    expect(one.statusCode).toBe(201);
    expect(one.json()).toMatchObject({ tags: ['Хөргүүртэй', 'Шинэ'] });
    const many = await api.post('/v1/units/batch', boss, {
      items: [
        { name: `${PREFIX}2`, tags: ['ХӨРГҮҮРТЭЙ', 'Уурхай'] },
        { name: `${PREFIX}3`, tags: ['уурхай'] },
        { name: `${PREFIX}4` },
      ],
    });
    expect(many.statusCode).toBe(200);
    const ids = (many.json() as Page).data.map((d) => d.id);
    expect(await Promise.all(ids.map(tagsOf))).toEqual([['Хөргүүртэй', 'Уурхай'], ['Уурхай'], []]);
  });

  it('жагсаалтыг шошгоор шүүнэ; fields=tags', async () => {
    await put(a, ['Хөргүүртэй']);
    await put(b, ['Хөргүүр']);
    const list = async (q: string) => ((await api.get(`/v1/units?${q}`, boss)).json() as Page).data;
    expect(await list(`fields=tags&tag=${encodeURIComponent('ХӨРГҮҮРТЭЙ')}`)).toEqual([{ id: a, tags: ['Хөргүүртэй'] }]);
    expect((await api.get('/v1/units/tags', boss)).json()).toEqual({
      data: [
        { tag: 'Хөргүүр', units: 1 },
        { tag: 'Хөргүүртэй', units: 1 },
      ],
    });
    expect((await api.get('/v1/units/tags', user(medium, 'viewer'))).json()).toEqual({ data: [] });
    expect(await list('tag=no-such')).toEqual([]);
    expect((await api.get('/v1/units?tag=', boss)).statusCode).toBe(400);
  });

  it('олон машинд: нэмэх, хасах, өөрөөр нэрлэх; өөрчлөгдсөнийг л тоолно', async () => {
    await put(a, ['Түрээс', 'Уурхай']);
    expect((await bulk({ unit_ids: [a, b, c], add: ['түрээс'] })).json()).toEqual({ updated: 3 });
    // Гурвууланд нь зэрэг хэрэглэж байгаа тул шинэ бичлэг нь байрандаа орно.
    expect(await tagsOf(a)).toEqual(['түрээс', 'Уурхай']);
    expect((await bulk({ unit_ids: [a, b, c], add: ['түрээс'] })).json()).toEqual({ updated: 0 });
    expect((await bulk({ unit_ids: [a, b], remove: ['ТҮРЭЭС'], add: ['Лизинг'] })).json()).toEqual({ updated: 2 });
    expect(await tagsOf(a)).toEqual(['Уурхай', 'Лизинг']);
    expect(await tagsOf(b)).toEqual(['Лизинг']);
    expect(await tagsOf(c)).toEqual(['түрээс']);
    const { rows } = await owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND object_id = $2 AND changes ? 'tags'`,
      [small.tenant.id, b],
    );
    expect(rows[0]?.n).toBeGreaterThan(0);
  });

  it('олон машинд: нэг нь болохгүй бол аль нь ч өөрчлөгдөхгүй', async () => {
    await put(a, Array.from({ length: 10 }, (_, i) => `t${String(i)}`));
    const full = await bulk({ unit_ids: [b, a], add: ['Илүү'] });
    expect(full.statusCode).toBe(400);
    expect(await tagsOf(b)).toEqual([]);
    const foreign = medium.units[0]?.id;
    expect((await bulk({ unit_ids: [b, foreign], add: ['x'] })).statusCode).toBe(404);
    expect(await tagsOf(b)).toEqual([]);
    // Олон машины шошгыг зэрэг хасахад 10-аас их байж болно.
    const many = Array.from({ length: 12 }, (_, i) => `t${String(i)}`);
    expect((await bulk({ unit_ids: [a, b], remove: many })).json()).toEqual({ updated: 1 });
    expect((await bulk({ unit_ids: [b] })).statusCode).toBe(400);
    expect((await bulk({ unit_ids: [], add: ['x'] })).statusCode).toBe(400);
  });

  it('эрх: харагч засахгүй; бүлгийн хэрэглэгч засах эрхтэй ч харагдахгүй машинд хүрэхгүй', async () => {
    const viewer = user(medium, 'viewer');
    const seen = (await api.get('/v1/units?limit=1&fields=name', viewer)).json() as Page;
    const visible = seen.data[0]?.id;
    const { rows } = await owner.query<{ id: string }>(
      `SELECT u.id::text AS id FROM units u WHERE u.tenant_id = $1 AND NOT EXISTS (
         SELECT 1 FROM unit_group_members m WHERE m.unit_id = u.id AND m.tenant_id = u.tenant_id) LIMIT 1`,
      [medium.tenant.id],
    );
    const hidden = rows[0]?.id ?? (await addHidden());
    expect((await bulk({ unit_ids: [visible], add: ['x'] }, viewer)).statusCode).toBe(403);
    const before = await owner.query<{ role_id: string }>('SELECT role_id FROM users WHERE id = $1', [viewer.id]);
    await owner.query('UPDATE users SET role_id = (SELECT role_id FROM users WHERE id = $1) WHERE id = $2', [
      user(medium, 'owner').id,
      viewer.id,
    ]);
    try {
      expect((await bulk({ unit_ids: [visible, hidden], add: ['x'] }, viewer)).statusCode).toBe(404);
      expect((await bulk({ unit_ids: [visible], add: ['x'] }, viewer)).json()).toEqual({ updated: 1 });
    } finally {
      await owner.query('UPDATE users SET role_id = $1 WHERE id = $2', [before.rows[0]?.role_id, viewer.id]);
    }
  });
});
