// GET /v1/units/{unit_id}/raw-packets (M08 түүхий мессеж харагч): ClickHouse raw_packets + undecoded шалтгаан,
// tenant + ACL, эрх (units.configure), cursor, ClickHouse унтарвал 503.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { buildSeed, type SeedUnit, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const [small, medium] = buildSeed() as [TenantSeed, TenantSeed, ...TenantSeed[]];
const DEAD_CH = 'http://127.0.0.1:1';

let owner: Pool;
let app: TestApp;
let chDown: TestApp;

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

async function ch(sql: string): Promise<void> {
  const res = await fetch(`${inject('clickhouseUrl')}/?database=gps`, {
    method: 'POST',
    body: sql,
    headers: { 'X-ClickHouse-User': 'gps', 'X-ClickHouse-Key': 'gps_ch_test' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(await res.text());
}

const ago = (ms: number): string => new Date(Date.now() - ms).toISOString().replace('T', ' ').replace('Z', '');
const pid = (n: number): string => `019b0000-0000-7000-8000-${n.toString().padStart(12, '0')}`;

interface Page {
  unit_id: string;
  data: { packet_id: string; payload_hex: string; size_bytes: number; undecoded: { reason: string } | null }[];
  next_cursor: string | null;
}

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  const a = unit(small, 0);
  const m = unit(medium, 0);
  // a: 5 пакет (1 нь давхардсан мөр — sink-ийн дахин оролдлого), 3-р нь decode хийгдээгүй.
  // medium: ижил unit_id-тай мөр — small-ийн хэрэглэгчид харагдахгүй.
  const rows = [1, 2, 3, 4, 5].map(
    (n) => `('${small.tenant.id}', '${a.id}', '${ago(n * 60_000)}', '${pid(n)}', '35209811010001${String(n)}', 'teltonika', 'tcp', '000F${String(n)}A', '10.0.0.${String(n)}:5000')`,
  );
  await ch(`INSERT INTO raw_packets (tenant_id, unit_id, received_at, packet_id, device_identifier, protocol, transport, payload_hex, remote_address) VALUES
    ${rows.join(',\n')},
    ('${small.tenant.id}', '${a.id}', '${ago(60_000)}', '${pid(1)}', '352098110100011', 'teltonika', 'tcp', '000F1A', ''),
    ('${medium.tenant.id}', '${a.id}', '${ago(30_000)}', '${pid(99)}', '1', 'gt06', 'tcp', 'FFFF', ''),
    ('${medium.tenant.id}', '${m.id}', '${ago(30_000)}', '${pid(98)}', '2', 'gt06', 'tcp', 'EEEE', '')`);
  await ch(`INSERT INTO undecoded_packets (tenant_id, unit_id, received_at, packet_id, device_identifier, protocol, transport, payload_hex, reason, detail) VALUES
    ('${small.tenant.id}', '${a.id}', '${ago(3 * 60_000)}', '${pid(3)}', '352098110100013', 'teltonika', 'tcp', '000F3A', 'parse_error', 'CRC'),
    ('${small.tenant.id}', '${a.id}', '${ago(2 * 60_000)}', '${pid(2)}', '352098110100012', 'teltonika', 'tcp', '000F2A', 'parse_error', '')`);
  // 2-р пакетыг дараа нь дахин задалж нөхсөн (ADR-0044).
  await ch(`INSERT INTO undecoded_packets (tenant_id, unit_id, received_at, packet_id, device_identifier, protocol, transport, payload_hex, reason, resolved_at) VALUES
    ('${small.tenant.id}', '${a.id}', '${ago(2 * 60_000)}', '${pid(2)}', '352098110100012', 'teltonika', 'tcp', '000F2A', 'parse_error', now64(3))`);
  app = await startApp();
  chDown = await startApp({ CLICKHOUSE_URL: DEAD_CH });
}, 120_000);

afterAll(async () => {
  await app.close();
  await chDown.close();
  await owner.end();
});

const window = (): string => {
  const to = new Date(Date.now() + 60_000).toISOString();
  const from = new Date(Date.now() - 3600_000).toISOString();
  return `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
};

describe('GET /v1/units/{unit_id}/raw-packets', () => {
  it('шинээс хуучин руу, давхардалгүй, hex + undecoded шалтгаан; cursor-оор бүгд', async () => {
    const a = unit(small, 0);
    const res = await app.get(`/v1/units/${a.id}/raw-packets?${window()}&limit=3`, user(small, 'owner'));
    expect(res.statusCode).toBe(200);
    const page = res.json() as Page;
    expect(page.data.map((d) => d.packet_id)).toEqual([pid(1), pid(2), pid(3)]);
    expect(page.data[0]).toMatchObject({ payload_hex: '000F1A', size_bytes: 3, undecoded: null });
    expect(page.data[1]?.undecoded, 'нөхсөн пакет').toBeNull();
    expect(page.data[2]?.undecoded).toMatchObject({ reason: 'parse_error' });
    expect(page.next_cursor).not.toBeNull();
    const next = await app.get(
      `/v1/units/${a.id}/raw-packets?${window()}&limit=3&after=${String(page.next_cursor)}`,
      user(small, 'owner'),
    );
    const rest = next.json() as Page;
    expect(rest.data.map((d) => d.packet_id)).toEqual([pid(4), pid(5)]);
    expect(rest.next_cursor).toBeNull();
  });

  it('өөр tenant-ийн мөр орохгүй (ижил unit_id ч)', async () => {
    const a = unit(small, 0);
    const page = (await app.get(`/v1/units/${a.id}/raw-packets?${window()}`, user(small, 'owner'))).json() as Page;
    expect(page.data.map((d) => d.payload_hex)).not.toContain('FFFF');
  });

  it('өөр tenant-ийн машин → 404', async () => {
    const m = unit(medium, 0);
    const res = await app.get(`/v1/units/${m.id}/raw-packets?${window()}`, user(small, 'owner'));
    expect(res.statusCode).toBe(404);
  });

  it('units.configure эрхгүй (viewer) → 403', async () => {
    const a = unit(small, 0);
    const res = await app.get(`/v1/units/${a.id}/raw-packets?${window()}`, user(small, 'viewer'));
    expect(res.statusCode).toBe(403);
  });

  it('буруу цонх, cursor → 400', async () => {
    const a = unit(small, 0);
    const wide = `from=2026-01-01T00:00:00Z&to=2026-03-01T00:00:00Z`;
    expect((await app.get(`/v1/units/${a.id}/raw-packets?${wide}`, user(small, 'owner'))).statusCode).toBe(400);
    expect((await app.get(`/v1/units/${a.id}/raw-packets?${window()}&after=xx`, user(small, 'owner'))).statusCode).toBe(400);
    expect((await app.get(`/v1/units/not-a-uuid/raw-packets?${window()}`, user(small, 'owner'))).statusCode).toBe(400);
  });

  it('ClickHouse унтарсан → 503', async () => {
    const a = unit(small, 0);
    const res = await chDown.get(`/v1/units/${a.id}/raw-packets?${window()}`, user(small, 'owner'));
    expect(res.statusCode).toBe(503);
  });
});
