// Гэрээ дуусах (M09): и-мэйл → баталгаа → `purge` процесс бүх сангаас устгана → акт. Өөр байгууллагад хүрэхгүй.
import type { AddressInfo } from 'node:net';
import Redis from 'iovalkey';
import type { Pool } from 'pg';
import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';
import { createPool } from '../../src/db/pool';
import { loadNotifyEnv } from '../../src/notify/notify-env';
import { startNotifier } from '../../src/notify/notifier';
import { loadPurgeEnv } from '../../src/purge/purge-env';
import { type Purger, startPurger } from '../../src/purge/purger';
import { ledgerKey, PURGE_TABLES } from '../../src/purge/run-purge';
import { ObjectStorage } from '../../src/storage/object-storage';
import { type FakeIdp, startFakeIdp } from './helpers/fake-idp';
import { fakeSmtp } from './helpers/fake-smtp';

const T = 'f1000000-0000-7000-8000-0000000000a1';
const O = 'f1000000-0000-7000-8000-0000000000b1';
const STAFF = 'f1000000-0000-7000-8000-0000000000c1';
const BACK = 'f1000000-0000-7000-8000-0000000000d1';

let owner: Pool;
let staff: FakeIdp;
let drivers: FakeIdp;
let storage: ObjectStorage;
let valkey: Redis;
let purger: Purger | null = null;
const logs: string[] = [];

async function ch(sql: string): Promise<string> {
  const res = await fetch(`${inject('clickhouseUrl')}/?database=gps`, {
    method: 'POST', body: sql, headers: { 'X-ClickHouse-User': 'gps', 'X-ClickHouse-Key': 'gps_ch_test' }, signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(text);
  return text.trim();
}
const env = (x: Record<string, string> = {}) =>
  loadPurgeEnv({
    PURGE_DATABASE_URL: inject('purgeUrl'),
    PURGE_USER_REALM_URL: staff.env['USER_IDP_REALM_URL'],
    PURGE_USER_IDP_CLIENT_SECRET: 'idp_test_secret',
    PURGE_DRIVER_REALM_URL: drivers.env['DRIVER_OIDC_ISSUER'],
    PURGE_DRIVER_IDP_CLIENT_SECRET: 'idp_test_secret',
    PURGE_CLICKHOUSE_PASSWORD: 'gps_purge_ch_local',
    CLICKHOUSE_URL: inject('clickhouseUrl'),
    VALKEY_URL: inject('valkeyUrl'),
    S3_ENDPOINT: inject('s3Url'),
    S3_CREATE_BUCKET: 'true',
    PURGE_PORT: '0',
    PURGE_POLL_MS: '100',
    ...x,
  });
const start = async (x: Record<string, string> = {}): Promise<Purger> => (purger = await startPurger(env(x), (_, text) => logs.push(text)));
const stop = async (): Promise<void> => {
  await purger?.close();
  purger = null;
};
const closing = async (): Promise<{ state: string; error: string | null; counts: Record<string, unknown> }> =>
  (await owner.query<{ state: string; error: string | null; counts: Record<string, unknown> }>(
    'SELECT state, error, counts FROM platform.tenant_closings WHERE tenant_id = $1', [T])).rows[0] ?? { state: '', error: null, counts: {} };
const account = (idp: FakeIdp, id: string): void => {
  idp.users.set(id, { id, username: id, enabled: true, attributes: {}, logouts: 0, locked: false });
};

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  staff = await startFakeIdp('user');
  drivers = await startFakeIdp('driver');
  storage = new ObjectStorage(env());
  valkey = new Redis(inject('valkeyUrl'));
  await owner.query(`INSERT INTO platform.staff (id, idp_subject, email, display_name, role) VALUES ($1, 'purge-super', 'super@purge.test', 'Админ', 'super_admin')`, [STAFF]);
  for (const [t, name] of [[T, 'Дуусах ХХК'], [O, 'Үлдэх ХХК']] as const) {
    await owner.query('INSERT INTO tenants (id, name, unit_limit, timezone) VALUES ($1, $2, 10, $3)', [t, name, 'Asia/Hovd']);
    await owner.query(`INSERT INTO roles (tenant_id, builtin, name) VALUES ($1, 'owner', 'Эзэн')`, [t]);
    await owner.query(
      `INSERT INTO users (tenant_id, idp_subject, email, display_name, role_id, unit_access)
       SELECT $1, $2, $3, 'Эзэн', id, 'all' FROM roles WHERE tenant_id = $1`, [t, `own-${t}`, `own-${t.slice(-2)}@purge.test`]);
    account(staff, `own-${t}`);
    const unit = (await owner.query<{ id: string }>(`INSERT INTO units (tenant_id, name, type) VALUES ($1, 'Машин', 'truck') RETURNING id`, [t])).rows[0]?.id ?? '';
    await ch(`INSERT INTO positions (tenant_id, unit_id, device_time, server_time, device_time_status, protocol, packet_id, record_index, dedupe_hash, has_position)
              SELECT '${t}', '${unit}', now64(3) - number, now64(3), 'ok', 'teltonika', generateUUIDv4(), 0, number, false FROM numbers(25)`);
    await ch(`INSERT INTO raw_packets (tenant_id, unit_id, received_at, packet_id) VALUES ('${t}', '${unit}', now64(3), generateUUIDv4())`);
    await ch(`INSERT INTO device_connections (tenant_id, unit_id, connected_at, last_seen_at, connection_id) VALUES ('${t}', '${unit}', now64(3), now64(3), generateUUIDv4())`);
    for (const key of [`t/${t}/units/a.jpg`, `reports/${t}/r/1/x.pdf`, `exports/${t}/e/1/z`]) await storage.put(key, Buffer.from('x'), 'text/plain');
    await valkey.set(`test:{${t}}:unit`, '1');
  }
}, 60_000);
afterAll(async () => {
  await stop();
  await staff.close();
  await drivers.close();
  await storage.removePrefix('purged/');
  storage.onModuleDestroy();
  valkey.disconnect();
  for (const table of ['units', 'users', 'roles']) await owner.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [O]);
  // Аудит ажилтан руу заадаг, зөвхөн нэмэгддэг: platform.staff үлдэнэ.
  await owner.query('DELETE FROM tenants WHERE id = ANY ($1::uuid[])', [[O, BACK]]);
  await owner.end();
});

it('хаасан тухай → баталгаагүй бол хүрэхгүй → бүх сангаас устгана → баталгааны и-мэйл', async () => {
  const mails: string[] = [];
  const smtp = fakeSmtp(mails);
  await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', r));
  const notifier = await startNotifier(
    loadNotifyEnv({ NOTIFY_DATABASE_URL: inject('notifyUrl'), SMTP_HOST: '127.0.0.1', SMTP_PORT: String((smtp.address() as AddressInfo).port), NOTIFY_PORT: '0', NOTIFY_POLL_MS: '50', WEB_URL: 'http://web.test' }),
    () => undefined,
  );
  const mine = (): string[] => mails.filter((m) => m.includes('own-a1@purge.test'));
  await owner.query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [T]);
  await vi.waitFor(() => {
    expect(mine()).toHaveLength(1);
  }, { timeout: 15_000 });
  await start();
  await new Promise((r) => setTimeout(r, 400));
  expect((await closing()).state).toBe('waiting');
  await stop();
  await owner.query(`UPDATE platform.tenant_closings SET closed_at = now() - interval '31 days', purge_after = now() - interval '1 day' WHERE tenant_id = $1`, [T]);
  await expect(owner.query('SELECT platform.confirm_tenant_purge($1, $2, $3, $4)', [STAFF, T, 'Буруу', 'гэрээ дууссан'])).rejects.toThrow('таарахгүй');
  await owner.query('SELECT platform.confirm_tenant_purge($1, $2, $3, $4)', [STAFF, T, 'Дуусах ХХК', 'гэрээ дууссан']);

  // Нэвтрэлтийн сервер унасан: алхмын нэртэй зогсоно, юу ч алдагдахгүй.
  staff.down = true;
  await start();
  await vi.waitFor(async () => {
    expect(await closing()).toMatchObject({ state: 'running', error: 'accounts' });
  }, { timeout: 15_000 });
  expect((await owner.query('SELECT 1 FROM units WHERE tenant_id = $1', [T])).rowCount).toBe(1);
  staff.down = false;
  await owner.query(`UPDATE platform.tenant_closings SET leased_until = now() WHERE tenant_id = $1`, [T]);

  // relay-гийн оронд: Kafka-д мэдэгдэл хүргэгдтэл дуусгахгүй.
  await vi.waitFor(async () => {
    expect(await ch(`SELECT count() FROM positions WHERE tenant_id = '${T}'`)).toBe('0');
    expect((await owner.query('SELECT 1 FROM outbox WHERE tenant_id = $1 AND published_at IS NULL', [T])).rowCount).toBeGreaterThan(0);
  }, { timeout: 30_000 });
  expect((await closing()).state).toBe('running');
  await owner.query('UPDATE outbox SET published_at = now() WHERE tenant_id = $1', [T]);
  await vi.waitFor(async () => {
    expect((await closing()).state).toBe('done');
  }, { timeout: 30_000 });

  const done = await closing();
  expect(done.error).toBeNull();
  expect(done.counts).toMatchObject({ accounts: 1, files: 3, positions: 25, raw_packets: 1, device_connections: 1, rows: { units: 1, users: 1, roles: 1 } });
  expect([...staff.users.keys()]).toEqual([`own-${O}`]);
  expect(await storage.names(`t/${T}/`)).toEqual([]);
  expect(await valkey.keys(`*${T}*`)).toEqual([]);
  expect(await storage.names('purged/')).toContain(ledgerKey(T));

  // Нөгөө байгууллага бүрэн хэвээр.
  expect(await ch(`SELECT count() FROM positions WHERE tenant_id = '${O}'`)).toBe('25');
  expect(await ch(`SELECT count() FROM raw_packets WHERE tenant_id = '${O}'`)).toBe('1');
  expect(await ch(`SELECT count() FROM device_connections WHERE tenant_id = '${O}'`)).toBe('1');
  expect((await owner.query('SELECT 1 FROM units WHERE tenant_id = $1', [O])).rowCount).toBe(1);
  for (const prefix of [`t/${O}/`, `reports/${O}/`, `exports/${O}/`]) expect(await storage.names(prefix)).toHaveLength(1);
  expect(await valkey.keys(`*${O}*`)).toHaveLength(1);

  const metrics = await (await fetch(`http://127.0.0.1:${String(purger?.port)}/metrics`)).text();
  expect(metrics).toContain('purge_attempts_total{result="done"} 1');
  expect(metrics).toContain('purge_db_up 1');
  await stop();

  await vi.waitFor(() => {
    expect(mine()).toHaveLength(2);
  }, { timeout: 15_000 });
  await notifier.close();
  await new Promise((r) => smtp.close(r));
  const { rows } = await owner.query(
    `SELECT m.kind, m.state, m.email FROM platform.tenant_closing_mails m JOIN platform.tenant_closings c ON c.id = m.closing_id WHERE c.tenant_id = $1 ORDER BY m.kind`, [T]);
  // Хаяг нь илгээсний дараа арилна.
  expect(rows).toEqual([{ kind: 'closed', state: 'sent', email: null }, { kind: 'deleted', state: 'sent', email: null }]);
}, 120_000);

it('ClickHouse-ийн tenant_id-тай хүснэгт бүр устгалд орно: шинээр нэмбэл энд унана', async () => {
  const tables = await ch(`SELECT DISTINCT table FROM system.columns WHERE database = 'gps' AND name = 'tenant_id' ORDER BY table`);
  // undecoded_packets: 30 хоногийн TTL. Гэрээ зогссоноос хойш шинээр орохгүй тул устгах өдөр хоосон.
  expect(tables.split('\n')).toEqual([...PURGE_TABLES, 'undecoded_packets'].sort());
});

it('нөөцөөс сэргээсэн санд устгасан байгууллага буцаж ирвэл мэдэгдэнэ, өөрөө устгахгүй', async () => {
  await owner.query(`INSERT INTO tenants (id, name, unit_limit) VALUES ($1, 'Амилсан', 1)`, [BACK]);
  await storage.put(ledgerKey(BACK), Buffer.from('{}'), 'application/json');
  logs.length = 0;
  await start();
  await vi.waitFor(() => {
    expect(logs.join('\n')).toContain(BACK);
  }, { timeout: 15_000 });
  expect(await (await fetch(`http://127.0.0.1:${String(purger?.port)}/metrics`)).text()).toContain('purge_resurrected_tenants 1');
  expect((await owner.query('SELECT 1 FROM tenants WHERE id = $1', [BACK])).rowCount).toBe(1);
  await stop();
});
