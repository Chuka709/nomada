// Өгөгдөл татах (M09): эзэн захиална → reports процесс багцална → ZIP; гэрээ зогссон ч нээлттэй; дэмжлэгийн холбоос; цэвэрлэгээ.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import type { DataExportView } from '../../src/data-exports/data-exports.controller';
import { createPool } from '../../src/db/pool';
import { loadNotifyEnv } from '../../src/notify/notify-env';
import { startNotifier } from '../../src/notify/notifier';
import { type Reporter, startReporter } from '../../src/reports/reporter';
import { loadReportsEnv } from '../../src/reports/reports-env';
import { ObjectStorage } from '../../src/storage/object-storage';
import { startApp, type TestApp, type TestUser } from './helpers/app';
import { fakeSmtp } from './helpers/fake-smtp';

const T = 'ef000000-0000-7000-8000-0000000000a1';
const O = 'ef000000-0000-7000-8000-0000000000b1';
const UNIT = 'ef000000-0000-7000-8000-000000000101';
const boss: TestUser = { tenantId: T, idpSubject: 'exp-owner' };
const manager: TestUser = { tenantId: T, idpSubject: 'exp-manager' };
const stranger: TestUser = { tenantId: O, idpSubject: 'exp-other' };
const URL = '/v1/data-exports';

let api: TestApp;
let owner: Pool;
let reporter: Reporter | null = null;

const start = async (x: Record<string, string> = {}): Promise<Reporter> =>
  (reporter = await startReporter(
    loadReportsEnv({
      REPORTS_DATABASE_URL: inject('reportsUrl'),
      CLICKHOUSE_URL: inject('clickhouseUrl'),
      REPORTS_CLICKHOUSE_PASSWORD: 'gps_reports_ch_local',
      S3_ENDPOINT: inject('s3Url'),
      S3_CREATE_BUCKET: 'true',
      REPORTS_PORT: '0',
      REPORTS_POLL_MS: '50',
      ...x,
    }),
    () => undefined,
  ));
async function stop(): Promise<void> {
  await reporter?.close();
  reporter = null;
}
async function ch(sql: string): Promise<void> {
  const res = await fetch(`${inject('clickhouseUrl')}/?database=gps`, {
    method: 'POST', body: sql, headers: { 'X-ClickHouse-User': 'gps', 'X-ClickHouse-Key': 'gps_ch_test' }, signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(await res.text());
}
const list = async (): Promise<DataExportView[]> => ((await api.get(URL, boss)).json() as { data: DataExportView[] }).data;
const ready = () =>
  vi.waitFor(async () => {
    const [e] = await list();
    expect(e?.status).toBe('ready');
    return e as DataExportView;
  }, { timeout: 30_000, interval: 100 });
function unzip(zip: Buffer): Record<string, string> {
  const dir = mkdtempSync(join(tmpdir(), 'exp-'));
  try {
    writeFileSync(join(dir, 'a.zip'), zip);
    const code = 'import sys,json,zipfile\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(json.dumps({i.filename:z.read(i).decode() for i in z.infolist()}))';
    return JSON.parse(execFileSync('python3', ['-c', code, join(dir, 'a.zip')], { timeout: 20_000 }).toString()) as Record<string, string>;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Түүхий MIME-ийн бүх хэсгийн текст. */
const textOf = (mail: string): string =>
  mail.split(/^--.*$/m).map((part) => {
    const at = part.indexOf('\n\n');
    const body = part.slice(at + 2);
    if (/encoding: base64/i.test(part.slice(0, at))) return Buffer.from(body, 'base64').toString('utf8');
    return body.replace(/=\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
  }).join('\n');

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  for (const [t, name] of [[T, 'Багц/ХХК'], [O, 'Өөр']]) {
    await owner.query('INSERT INTO tenants (id, name, unit_limit, timezone) VALUES ($1, $2, 10, $3)', [t, name, 'Asia/Hovd']);
    await owner.query(`INSERT INTO roles (tenant_id, builtin, name) VALUES ($1, 'owner', 'Эзэн'), ($1, NULL, 'Менежер')`, [t]);
  }
  await owner.query(
    `INSERT INTO users (tenant_id, idp_subject, email, display_name, role_id, unit_access)
     SELECT r.tenant_id, v.sub, v.sub || '@exp.test', v.sub, r.id, 'all' FROM roles r
       JOIN (VALUES ($1::uuid, 'Эзэн', 'exp-owner'), ($1, 'Менежер', 'exp-manager'), ($2::uuid, 'Эзэн', 'exp-other')) v (t, role, sub) ON v.t = r.tenant_id AND v.role = r.name`,
    [T, O],
  );
  await owner.query(`INSERT INTO units (id, tenant_id, name, type) VALUES ($1, $2, '1234 УБА', 'truck'), (gen_random_uuid(), $3, 'Бусдын машин', 'car')`, [UNIT, T, O]);
  await owner.query(
    `INSERT INTO geofences (tenant_id, name, kind, geometry, radius_m) VALUES ($1, 'Агуулах', 'circle', ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326), 200)`, [T]);
  const row = (at: string, i: number, tenant = T) =>
    `('${tenant}', '${UNIT}', '${at}', '${at}', 'ok', 'teltonika', '019c0000-0000-7000-8000-00000000000${String(i)}', 0, ${String(i)}, true, 47.9, 106.9, 55.5, true, 'OK', true, {'io_1': 7}, {'temp': 1.5}, {'vin': 'a"b'})`;
  await ch(`INSERT INTO positions (tenant_id, unit_id, device_time, server_time, device_time_status, protocol, packet_id, record_index, dedupe_hash, has_position,
      latitude, longitude, speed_kmh, valid, quality, ignition, params_int, params_float, params_str) VALUES
      ${row('2026-11-30 16:59:59', 1)}, ${row('2026-11-30 17:00:00', 2)}, ${row('2026-11-30 17:00:00', 3, O)}`);
  // Sink-ийн давхардал.
  await ch(`INSERT INTO positions (tenant_id, unit_id, device_time, server_time, device_time_status, protocol, packet_id, record_index, dedupe_hash, has_position,
      latitude, longitude, speed_kmh, valid, quality, ignition, params_int, params_float, params_str) VALUES ${row('2026-11-30 17:00:00', 2)}`);
  api = await startApp();
}, 60_000);
afterAll(async () => {
  await stop();
  await api.close();
  for (const table of ['data_exports', 'audit_log', 'geofences', 'units', 'users', 'roles'])
    await owner.query(`DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`, [[T, O]]).catch(() => undefined);
  await owner.end();
});

describe('өгөгдөл татах', () => {
  let id = '';
  it('зөвхөн эзэн; гэрээ зогссон ч болно', async () => {
    await owner.query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [T]);
    for (const r of [await api.get(URL, manager), await api.post(URL, manager)]) expect(r.statusCode).toBe(403);
    const r = await api.post(URL, boss);
    expect(r.statusCode).toBe(202);
    id = (r.json() as { id: string }).id;
    expect((await api.post(URL, boss)).statusCode).toBe(409);
    expect((await api.get(`${URL}/${id}/file`, boss)).statusCode).toBe(404);
    expect(await list()).toMatchObject([{ id, status: 'queued', by_support: false, units_total: 1, bytes: null }]);
  });

  it('багц: бүх хүснэгт, сар байгууллагын цагаар, бусдынх үгүй', async () => {
    await start();
    const e = await ready();
    expect(e.units_done).toBe(1);
    const r = await api.get(`${URL}/${id}/file`, boss);
    expect(r.statusCode).toBe(200);
    expect(Number(r.headers['content-length'])).toBe(r.rawPayload.length);
    expect(r.headers['content-disposition']).toContain(encodeURIComponent('Багц_ХХК '));
    const files = unzip(r.rawPayload);
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['Уншина уу.txt', 'Машин.csv', 'Жолооч.csv', 'Захиалга.csv', 'Геозон.kml']));
    expect(files['Машин.csv']).toContain('1234 УБА,,Ачааны');
    expect(JSON.stringify(files)).not.toContain('Бусдын машин');
    expect(files['Геозон.kml']).toMatch(/<name>Агуулах<\/name>.*<Polygon>/);
    // 17:00 UTC = Ховдын 00:00: сарын зааг.
    const nov = files['Байршлын түүх/1234 УБА/2026-11.csv']?.trimEnd().split('\r\n');
    const dec = files['Байршлын түүх/1234 УБА/2026-12.csv']?.trimEnd().split('\r\n');
    expect(nov).toHaveLength(2);
    expect(dec).toHaveLength(2);
    expect(dec?.[1]).toBe('"2026-12-01 00:00:00","2026-12-01 00:00:00","47.9","106.9","","55.5","","","","тийм","OK","асаалттай","{""io_1"":7,""temp"":1.5,""vin"":""a\\""b""}"');
    const log = await owner.query(`SELECT action, actor_name, changes->'via'->>'new' AS via FROM audit_log WHERE tenant_id = $1 AND object_type = 'data_export' ORDER BY id`, [T]);
    expect(log.rows).toEqual([{ action: 'create', actor_name: 'exp-owner', via: null }, { action: 'export', actor_name: 'exp-owner', via: 'web' }]);
  });

  it('өөр байгууллагын эзэн: байхгүй мэт', async () => {
    expect((await api.get(`${URL}/${id}/file`, stranger)).statusCode).toBe(404);
    expect(((await api.get(URL, stranger)).json() as { data: unknown[] }).data).toEqual([]);
  });

  it('дэмжлэгийн холбоос: и-мэйлээр, нэвтрэхгүй татна, дахин илгээвэл хуучин нь хүчингүй', async () => {
    await owner.query(`INSERT INTO platform.staff (id, idp_subject, email, display_name, role)
      VALUES ('ef000000-0000-7000-8000-000000000301', 'exp-staff', 'exp@staff.test', 'x', 'support') ON CONFLICT DO NOTHING`);
    const send = async () => {
      const r = await owner.query<{ r: string }>(`SELECT platform.send_data_export('ef000000-0000-7000-8000-000000000301', $1, 'утсаар хүссэн') AS r`, [T]);
      expect(r.rows[0]?.r).toBe('sent');
    };
    const mails: string[] = [];
    const smtp = fakeSmtp(mails);
    await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', resolve));
    const notifier = await startNotifier(
      loadNotifyEnv({ NOTIFY_DATABASE_URL: inject('notifyUrl'), SMTP_HOST: '127.0.0.1', SMTP_PORT: String((smtp.address() as AddressInfo).port), NOTIFY_PORT: '0', NOTIFY_POLL_MS: '50', WEB_URL: 'http://web.test' }),
      () => undefined,
    );
    try {
      const token = async (n: number): Promise<string> =>
        vi.waitFor(() => {
          // Гэрээ зогссон тухай и-мэйл мөн энд ирнэ.
          const tokens = mails.flatMap((m) => /\/export#(exp_[\w-]{64})/.exec(textOf(m))?.[1] ?? []);
          expect(tokens).toHaveLength(n);
          const found = tokens.at(-1);
          expect(found).toBeDefined();
          return found as string;
        }, { timeout: 15_000 });
      await send();
      const first = await token(1);
      const info = await api.post('/v1/data-export-links/check', undefined, { token: first });
      expect(info.statusCode).toBe(200);
      expect(info.json()).toMatchObject({ organization: 'Багц/ХХК' });
      const file = await api.post('/v1/data-export-links/file', undefined, { token: first });
      expect(Object.keys(unzip(file.rawPayload))).toContain('Машин.csv');
      const log = await owner.query(`SELECT actor_name, changes->'via'->>'new' AS via FROM audit_log WHERE tenant_id = $1 ORDER BY id DESC LIMIT 1`, [T]);
      expect(log.rows).toEqual([{ actor_name: 'exp-owner', via: 'link' }]);
      await send();
      const second = await token(2);
      expect((await api.post('/v1/data-export-links/check', undefined, { token: first })).statusCode).toBe(410);
      expect((await api.post('/v1/data-export-links/check', undefined, { token: second })).statusCode).toBe(200);
      expect((await api.post('/v1/data-export-links/file', undefined, { token: 'exp_x' })).statusCode).toBe(410);
      expect(mails.every((m) => m.includes('exp-owner@exp.test'))).toBe(true);
    } finally {
      await notifier.close();
      await new Promise((resolve) => smtp.close(resolve));
    }
  });

  it('хугацаа дуусахад татагдахгүй, файл нь устана', async () => {
    const part = (await owner.query<{ parts: string[] }>('SELECT parts FROM data_export_files WHERE tenant_id = $1 LIMIT 1', [T])).rows[0]?.parts[0];
    await owner.query(`UPDATE data_exports SET expires_at = now() - interval '7 hours' WHERE tenant_id = $1`, [T]);
    expect((await api.get(`${URL}/${id}/file`, boss)).statusCode).toBe(404);
    await reporter?.cleanup();
    expect(await list()).toMatchObject([{ id, status: 'expired' }]);
    expect((await owner.query('SELECT 1 FROM data_export_files WHERE tenant_id = $1', [T])).rowCount).toBe(0);
    const storage = new ObjectStorage(loadReportsEnv({ REPORTS_DATABASE_URL: inject('reportsUrl'), S3_ENDPOINT: inject('s3Url') }));
    expect(await storage.get(part ?? '')).toBeNull();
    storage.onModuleDestroy();
  });

  it('түр саатал: дахин оролдоно, дууссан файлаас үргэлжилнэ', async () => {
    await stop();
    expect((await api.post(URL, boss)).statusCode).toBe(202);
    await start({ CLICKHOUSE_URL: 'http://127.0.0.1:9' });
    await vi.waitFor(async () => {
      expect((await owner.query(`SELECT 1 FROM data_exports WHERE tenant_id = $1 AND status = 'queued' AND failures = 1`, [T])).rowCount).toBe(1);
    }, { timeout: 15_000 });
    const before = (await owner.query<{ slot: string; parts: string[] }>('SELECT slot, parts FROM data_export_files WHERE tenant_id = $1 ORDER BY slot', [T])).rows;
    expect(before.length).toBeGreaterThan(5);
    await stop();
    await owner.query(`UPDATE data_exports SET due_at = now() WHERE tenant_id = $1 AND status = 'queued'`, [T]);
    await start();
    const e = await ready();
    const after = (await owner.query<{ slot: string; parts: string[] }>('SELECT slot, parts FROM data_export_files WHERE tenant_id = $1 ORDER BY slot', [T])).rows;
    expect(after).toEqual(expect.arrayContaining(before));
    expect(Object.keys(unzip((await api.get(`${URL}/${e.id}/file`, boss)).rawPayload))).toHaveLength(after.length);
  });
});
