// Нийтийн төлөв (ADR-0028): нэвтрэлтгүй, зөвхөн ерөнхий төлөв ба нийтэлсэн, дуусаагүй засвар.
import type { Pool } from 'pg';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import type { ServiceStatusView } from '../../src/health/service-status.controller';
import { startApp, type TestApp } from './helpers/app';

const STAFF = 'e7000000-0000-7000-8000-0000000000c1';
const id = (n: number): string => `e7000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let api: TestApp;
let owner: Pool;

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await owner.query(`INSERT INTO platform.staff (id, idp_subject, email, display_name, role) VALUES ($1, 'st-staff', 's@st.test', 'Болд', 'support')`, [STAFF]);
  await owner.query(
    `INSERT INTO app.announcements (id, kind, title, body, publish_at, work_from, until, updated_by)
     SELECT v.id::uuid, v.kind, v.title, 'Дотор бичвэр', now() + v.at, now() + v.work, now() + v.until, $6 FROM (VALUES
       ($1, 'maintenance', 'Ноорог', NULL::interval, interval '1 hour', interval '2 hours'),
       ($2, 'maintenance', 'Товлосон', interval '1 hour', interval '2 hours', interval '3 hours'),
       ($3, 'maintenance', 'Сервер шинэчлэх', interval '-1 hour', interval '1 hour', interval '2 hours'),
       ($4, 'maintenance', 'Дууссан', interval '-3 hours', interval '-2 hours', interval '-1 hour'),
       ($5, 'notice', 'Зарлал', interval '-1 hour', NULL, interval '1 day')) v (id, kind, title, at, work, until)`,
    [id(1), id(2), id(3), id(4), id(5), STAFF],
  );
  api = await startApp();
}, 60_000);
afterAll(async () => {
  await api.close();
  await owner.query('DELETE FROM app.announcements WHERE updated_by = $1', [STAFF]);
  await owner.query('DELETE FROM platform.staff WHERE id = $1', [STAFF]).catch(() => undefined);
  await owner.end();
});

it('token-гүй: ерөнхий төлөв, зөвхөн нийтэлсэн засвар; дараагийн хүсэлт кэшээс', async () => {
  const res = await api.get('/v1/service-status');
  expect(res.statusCode).toBe(200);
  const v = res.json() as ServiceStatusView;
  expect(Object.keys(v.services).sort()).toEqual(['alerts', 'data', 'devices', 'history', 'location', 'messages', 'reports']);
  expect(v.services).toMatchObject({ data: 'ok', devices: 'unknown' });
  const mine = v.maintenance?.filter((m) => m.id.startsWith('e7000000'));
  expect(mine).toMatchObject([{ id: id(3), title: 'Сервер шинэчлэх' }]);
  expect(Object.keys(mine?.[0] ?? {}).sort()).toEqual(['id', 'title', 'until', 'work_from']);
  expect((await api.get('/v1/service-status')).json()).toEqual(v);
});
