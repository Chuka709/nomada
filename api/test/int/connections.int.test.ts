// GET /v1/units/{unit_id}/connections (M08 холболтын түүх, ADR-0046).
import type { Pool } from 'pg';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [small, medium] = buildSeed() as [TenantSeed, TenantSeed, ...TenantSeed[]];
const MIN = 60_000;
const now = Date.now();
// Бусад тестийн файл ижил машинд холболт бичдэггүй.
const unitId = small.units[1]?.id ?? '';
const foreign = medium.units[1]?.id ?? '';
const cid = (n: number): string => `019b0000-0000-7000-8001-${n.toString().padStart(12, '0')}`;
const at = (minutesAgo: number): string => new Date(now - minutesAgo * MIN).toISOString().replace('T', ' ').replace('Z', '');

let owner: Pool;
let app: TestApp;
let chDown: TestApp;

const user = (t: TenantSeed, login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};

interface Item {
  connection_id: string;
  state: string;
  connected_at: string;
  disconnected_at: string | null;
  last_message_at: string;
  close_reason: string | null;
  messages: number;
}
interface Page {
  data: Item[];
  next_cursor: string | null;
}
const url = (unit: string, fromMin: number, toMin = -1, more = ''): string =>
  `/v1/units/${unit}/connections?from=${new Date(now - fromMin * MIN).toISOString()}&to=${new Date(now - toMin * MIN).toISOString()}${more}`;
const list = async (fromMin: number, toMin?: number, more?: string): Promise<Page> => {
  const res = await app.get(url(unitId, fromMin, toMin, more), user(small, 'owner'));
  expect(res.statusCode).toBe(200);
  return res.json() as Page;
};
const ids = (p: Page): string[] => p.data.map((d) => d.connection_id);

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  // [холболт, байгууллага, холбогдсон, сүүлд, салсан, шалтгаан, мессеж, sequence] — минутын өмнө
  const rows: [number, string, number, number, number | null, string, number, number][] = [
    [1, small.tenant.id, 200, 200, null, '', 1, 1],
    [1, small.tenant.id, 200, 170, 160, 'idle_timeout', 9, 2],
    [2, small.tenant.id, 100, 80, null, '', 4, 2],
    [3, small.tenant.id, 20, 20, null, '', 1, 1],
    [3, small.tenant.id, 20, 5, null, '', 3, 2],
    [9, medium.tenant.id, 10, 10, null, '', 1, 1],
  ];
  const res = await fetch(`${inject('clickhouseUrl')}/?database=gps`, {
    method: 'POST',
    body: `INSERT INTO device_connections (tenant_id, unit_id, connected_at, connection_id, last_seen_at, disconnected_at, close_reason, messages, sequence, protocol) VALUES ${rows
      .map(([n, t, c, s, d, r, m, q]) => `('${t}','${unitId}','${at(c)}','${cid(n)}','${at(s)}',${d === null ? 'NULL' : `'${at(d)}'`},'${r}',${String(m)},${String(q)},'teltonika')`)
      .join(',')}`,
    headers: { 'X-ClickHouse-User': 'gps', 'X-ClickHouse-Key': 'gps_ch_test' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(await res.text());
  app = await startApp();
  chDown = await startApp({ CLICKHOUSE_URL: 'http://127.0.0.1:1' });
}, 120_000);

afterAll(async () => {
  await app.close();
  await chDown.close();
  await owner.end();
});

it('шинээс хуучин руу; нэг холболт нэг мөр, сүүлийн байдлаараа; өөр байгууллагынх орохгүй', async () => {
  const page = await list(300);
  expect(ids(page)).toEqual([cid(3), cid(2), cid(1)]);
  expect(page.data.map((d) => d.state)).toEqual(['open', 'lost', 'closed']);
  expect(page.data[0]).toMatchObject({ disconnected_at: null, close_reason: null, messages: 3 });
  expect(page.data[1]?.last_message_at, 'мэдээ тасарсан ч сүүлийн цаг нь бий').toBe(new Date(now - 80 * MIN).toISOString());
  expect(page.data[2]).toMatchObject({
    connected_at: new Date(now - 200 * MIN).toISOString(),
    disconnected_at: new Date(now - 160 * MIN).toISOString(),
    close_reason: 'idle_timeout',
    messages: 9,
  });
});

it('цонхноос өмнө холбогдож, цонхонд үргэлжилсэн нь орно; дууссан нь орохгүй', async () => {
  expect(ids(await list(165, 150))).toEqual([cid(1)]);
  expect(ids(await list(150, 110))).toEqual([]);
});

it('хуудаслалт', async () => {
  const first = await list(300, -1, '&limit=2');
  expect(ids(first)).toEqual([cid(3), cid(2)]);
  const rest = await list(300, -1, `&limit=2&after=${String(first.next_cursor)}`);
  expect(ids(rest)).toEqual([cid(1)]);
  expect(rest.next_cursor).toBeNull();
});

it('эрхгүй 403, харагдахгүй машин 404, буруу хүсэлт 400, сан унтарсан 503', async () => {
  const o = user(small, 'owner');
  expect((await app.get(url(unitId, 60), user(small, 'viewer'))).statusCode).toBe(403);
  expect((await app.get(url(foreign, 60), o)).statusCode).toBe(404);
  expect((await app.get(url('x', 60), o)).statusCode).toBe(400);
  expect((await app.get(url(unitId, 60 * 24 * 40), o)).statusCode).toBe(400);
  expect((await app.get(url(unitId, 60, -1, '&after=xx'), o)).statusCode).toBe(400);
  expect((await chDown.get(url(unitId, 60), o)).statusCode).toBe(503);
});
