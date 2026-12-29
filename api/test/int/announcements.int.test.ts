// Зарлал, шинэчлэлийн мэдээ (M09): ноорог далд, хэн юуг «шинэ» гэж харах, зурвас, уншсан тэмдэглэгээ хүн бүрд.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { AnnouncementView, Banner } from '../../src/announcements/announcements.controller';
import { createPool } from '../../src/db/pool';
import { startApp, type TestApp, type TestUser } from './helpers/app';

const T = 'e6000000-0000-7000-8000-0000000000a1';
const O = 'e6000000-0000-7000-8000-0000000000b1';
const STAFF = 'e6000000-0000-7000-8000-0000000000c1';
const bat: TestUser = { tenantId: T, idpSubject: 'ann-bat' };
const late: TestUser = { tenantId: T, idpSubject: 'ann-late' };
const other: TestUser = { tenantId: O, idpSubject: 'ann-other' };
const id = (n: number): string => `e6000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [DRAFT, SCHEDULED, OLD, RELEASE, NOTICE, WORK, ENDED] = [1, 2, 3, 4, 5, 6, 7].map(id) as [string, string, string, string, string, string, string];

let api: TestApp;
let owner: Pool;
// Бусад тестийн мөр холилдохгүй.
const mine = <X extends { id: string }>(rows: X[]): X[] => rows.filter((r) => r.id.startsWith('e6000000'));
const list = async (u: TestUser) => mine(((await api.get('/v1/announcements', u)).json() as { data: AnnouncementView[] }).data);
const active = async (u: TestUser) => {
  const r = (await api.get('/v1/announcements/active', u)).json() as { unread: number; banners: Banner[] };
  return { ...r, banners: mine(r.banners).map((b) => b.id) };
};
const read = (u: TestUser, ids: unknown) => api.post('/v1/announcements/read', u, { ids });

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  for (const t of [T, O]) {
    await owner.query('INSERT INTO tenants (id, name, unit_limit) VALUES ($1, $2, 10)', [t, t === T ? 'Мэдээ ХХК' : 'Өөр']);
    await owner.query(`INSERT INTO roles (tenant_id, builtin, name) VALUES ($1, 'owner', 'Эзэн')`, [t]);
  }
  await owner.query(
    `INSERT INTO users (tenant_id, idp_subject, email, display_name, role_id, unit_access, created_at)
     SELECT r.tenant_id, v.sub, v.sub || '@ann.test', v.sub, r.id, 'all', now() - v.age FROM roles r
       JOIN (VALUES ($1::uuid, 'ann-bat', interval '1 year'), ($1, 'ann-late', interval '0'), ($2::uuid, 'ann-other', interval '1 year')) v (t, sub, age) ON v.t = r.tenant_id`,
    [T, O],
  );
  await owner.query(`INSERT INTO platform.staff (id, idp_subject, email, display_name, role) VALUES ($1, 'ann-staff', 's@ann.test', 'Болд', 'support')`, [STAFF]);
  await owner.query(
    `INSERT INTO app.announcements (id, kind, title, body, publish_at, work_from, until, updated_by)
     SELECT v.id::uuid, v.kind, 'Гарчиг', 'Бичвэр', now() + v.at, now() + v.work, now() + v.until, $8 FROM (VALUES
       ($1, 'release', NULL::interval, NULL::interval, NULL::interval),
       ($2, 'notice', interval '1 hour', NULL, interval '2 hours'),
       ($3, 'release', interval '-70 days', NULL, NULL),
       ($4, 'release', interval '-1 day', NULL, NULL),
       ($5, 'notice', interval '-2 hours', NULL, interval '1 day'),
       ($6, 'maintenance', interval '-3 hours', interval '1 hour', interval '3 hours'),
       ($7, 'notice', interval '-4 days', NULL, interval '-3 days')) v (id, kind, at, work, until)`,
    [DRAFT, SCHEDULED, OLD, RELEASE, NOTICE, WORK, ENDED, STAFF],
  );
  api = await startApp();
}, 60_000);
afterAll(async () => {
  await api.close();
  await owner.query('DELETE FROM app.announcements WHERE updated_by = $1', [STAFF]);
  for (const table of ['audit_log', 'users', 'roles'])
    await owner.query(`DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`, [[T, O]]).catch(() => undefined);
  await owner.end();
});

describe('зарлал', () => {
  it('ноорог, товлосон нь харагдахгүй; «шинэ» нь хуучин, дууссан, бүртгүүлэхээс өмнөхөд гарахгүй', async () => {
    expect((await list(bat)).map((a) => [a.id, a.unread])).toEqual([[NOTICE, true], [WORK, true], [RELEASE, true], [ENDED, false], [OLD, false]]);
    // Шинэ хэрэглэгч: хүчинтэй зарлалыг харна, өмнөх шинэчлэл шинэ биш.
    expect((await list(late)).filter((a) => a.unread).map((a) => a.id)).toEqual([NOTICE, WORK]);
    expect((await active(late)).banners).toEqual([WORK, NOTICE]);
  });

  it('уншсан тэмдэглэгээ зөвхөн тухайн хүнд; далд зарлал тэмдэглэгдэхгүй; буруу оролт 400', async () => {
    const before = (await active(bat)).unread;
    expect((await read(bat, [NOTICE, NOTICE, DRAFT, SCHEDULED, id(99)])).statusCode).toBe(204);
    expect((await read(bat, [NOTICE])).statusCode).toBe(204);
    expect(await active(bat)).toEqual({ unread: before - 1, banners: [WORK] });
    expect((await active(other)).banners).toEqual([WORK, NOTICE]);
    const { rows } = await owner.query('SELECT announcement_id FROM announcement_reads WHERE tenant_id = $1', [T]);
    expect(rows).toEqual([{ announcement_id: NOTICE }]);
    for (const bad of [[], ['x'], 'x', Array.from({ length: 51 }, (_, i) => id(i))]) expect((await read(bat, bad)).statusCode).toBe(400);
  });

  it('засвар эхэлмэгц уншсан хүнд ч зурвас буцаж гарна', async () => {
    await read(bat, [WORK]);
    expect((await active(bat)).banners).toEqual([]);
    await owner.query(`UPDATE app.announcements SET work_from = now() - interval '1 minute' WHERE id = $1`, [WORK]);
    const r = (await api.get('/v1/announcements/active', bat)).json() as { banners: Banner[] };
    expect(mine(r.banners)).toMatchObject([{ id: WORK, kind: 'maintenance', ongoing: true }]);
  });

  it('гэрээ зогссон байгууллага ч харна', async () => {
    await owner.query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [O]);
    expect((await api.get('/v1/announcements', other)).statusCode).toBe(200);
  });
});
