// GET /v1/units/{unit_id}/track (M01 трек): ClickHouse positions, tenant + ACL, эрх (positions.view), хугацаагаар
// өсөхөөр, давхардалгүй, cursor, хүчингүй цэг, хялбарчлал, ClickHouse унтарвал 503.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { json } from 'node:stream/consumers';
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
let valhalla: Server;
/** Хуурамч Valhalla: ирсэн биеийг хадгална; `reply` өгөөгүй бол цэгүүдийг өөр дээр нь тааруулна. */
const asked: { path?: string; body: { shape: { lat: number; lon: number; time: number }[] } }[] = [];
let reply: { status: number; body: unknown } | null = null;

const encode = (pts: { lat: number; lon: number }[]): string => {
  let out = '';
  const prev = [0, 0];
  for (const p of pts) {
    [Math.round(p.lat * 1e6), Math.round(p.lon * 1e6)].forEach((v, k) => {
      const d = v - (prev[k] ?? 0);
      prev[k] = v;
      let n = d < 0 ? ~(d << 1) : d << 1;
      for (; n >= 32; n >>>= 5) out += String.fromCharCode((32 | (n & 31)) + 63);
      out += String.fromCharCode(n + 63);
    });
  }
  return out;
};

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

// Тогтмол эхлэл (минутын нарийвчлалтай) — цэг i нь base + i минут.
const BASE = Math.floor((Date.now() - 3 * 3600_000) / 60_000) * 60_000;
const at = (i: number): string => new Date(BASE + i * 60_000).toISOString().replace('T', ' ').replace('Z', '');
const iso = (i: number): string => new Date(BASE + i * 60_000).toISOString();
const pid = (n: number): string => `019b0000-0000-7000-8000-${n.toString().padStart(12, '0')}`;

interface Page {
  unit_id: string;
  data: {
    device_time: string;
    position: { lat: number; lon: number; speed_kmh: number | null; valid: boolean };
    ignition: boolean | null;
  }[];
  next_cursor: string | null;
}

const COLS =
  'tenant_id, unit_id, device_time, server_time, device_time_status, protocol, packet_id, record_index, has_position, latitude, longitude, speed_kmh, course_deg, valid, ignition';

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  const a = unit(small, 2);
  const m = unit(medium, 2);
  // a: 0..5 минутад зүүн тийш шулуун (0.01° тутам) — 1-р цэг давхардсан (sink-ийн дахин оролдлого),
  // 3-р цэг хүчингүй, 6-р цэг байршилгүй. medium: ижил unit_id-тай мөр — small-д харагдахгүй.
  const row = (tenant: string, u: string, i: number, lat: number, valid = true, has = true): string =>
    `('${tenant}', '${u}', '${at(i)}', '${at(i)}', 'ok', 'teltonika', '${pid(i)}', 0, ${String(has)}, ${String(lat)}, ${String(106.9 + i * 0.01)}, ${String(10 * i)}, 90, ${String(valid)}, ${i < 4 ? 'true' : 'false'})`;
  await ch(`INSERT INTO positions (${COLS}) VALUES
    ${[0, 1, 2, 3, 4, 5].map((i) => row(small.tenant.id, a.id, i, 47.9, i !== 3)).join(',\n')},
    ${row(small.tenant.id, a.id, 1, 47.9)},
    ${row(small.tenant.id, a.id, 6, 0, true, false)},
    ${row(medium.tenant.id, a.id, 2, 10)},
    ${row(medium.tenant.id, m.id, 2, 10)}`);
  valhalla = createServer((req, res) => {
    void json(req).then((raw) => {
      const body = raw as (typeof asked)[number]['body'];
      asked.push({ ...(req.url === undefined ? {} : { path: req.url }), body });
      res.writeHead(reply?.status ?? 200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify(
          reply?.body ?? {
            shape: encode(body.shape),
            edges: [{ begin_shape_index: 0, end_shape_index: body.shape.length - 1 }],
            matched_points: body.shape.map((q) => ({
              lat: q.lat,
              lon: q.lon,
              type: 'matched',
              edge_index: 0,
              distance_from_trace_point: 1,
            })),
          },
        ),
      );
    });
  });
  await new Promise<void>((done) => valhalla.listen(0, '127.0.0.1', done));
  app = await startApp({ VALHALLA_URL: `http://127.0.0.1:${String((valhalla.address() as AddressInfo).port)}` });
  chDown = await startApp({ CLICKHOUSE_URL: DEAD_CH });
}, 120_000);

afterAll(async () => {
  await app.close();
  await chDown.close();
  await owner.end();
  valhalla.close();
});

const window = (): string => `from=${encodeURIComponent(iso(-1))}&to=${encodeURIComponent(iso(30))}`;

describe('GET /v1/units/{unit_id}/track', () => {
  it('хугацаагаар өсөхөөр, давхардалгүй, хүчингүй/байршилгүй цэггүй; cursor-оор бүгд', async () => {
    const a = unit(small, 2);
    const v = user(small, 'viewer');
    const res = await app.get(`/v1/units/${a.id}/track?${window()}&limit=3`, v);
    expect(res.statusCode).toBe(200);
    const page = res.json() as Page;
    expect(page.unit_id).toBe(a.id);
    expect(page.data.map((d) => d.device_time)).toEqual([iso(0), iso(1), iso(2)]);
    expect(page.data[1]).toMatchObject({ position: { lat: 47.9, speed_kmh: 10, valid: true }, ignition: true });
    expect(page.next_cursor).not.toBeNull();
    const rest = (
      await app.get(`/v1/units/${a.id}/track?${window()}&limit=3&after=${String(page.next_cursor)}`, v)
    ).json() as Page;
    expect(rest.data.map((d) => d.device_time)).toEqual([iso(4), iso(5)]);
    expect(rest.data[0]?.ignition).toBe(false);
    expect(rest.next_cursor).toBeNull();
  });

  it('асаалтын утас холбогдоогүй машин (ignition_sensor = none) → ignition null', async () => {
    const a = unit(small, 2);
    await owner.query(`UPDATE units SET ignition_sensor = 'none' WHERE id = $1`, [a.id]);
    try {
      const page = (await app.get(`/v1/units/${a.id}/track?${window()}`, user(small, 'owner'))).json() as Page;
      expect(page.data.length).toBeGreaterThan(0);
      expect(page.data.every((d) => d.ignition === null)).toBe(true);
    } finally {
      await owner.query(`UPDATE units SET ignition_sensor = 'connected' WHERE id = $1`, [a.id]);
    }
  });

  it('include_invalid — хүчингүй цэг орно; simplify — шулуун замын дунд цэгүүд хасагдана', async () => {
    const a = unit(small, 2);
    const o = user(small, 'owner');
    const all = (await app.get(`/v1/units/${a.id}/track?${window()}&include_invalid=true`, o)).json() as Page;
    expect(all.data).toHaveLength(6);
    expect(all.data[3]?.position.valid).toBe(false);
    const simple = (await app.get(`/v1/units/${a.id}/track?${window()}&simplify=50`, o)).json() as Page;
    expect(simple.data.map((d) => d.device_time)).toEqual([iso(0), iso(5)]);
  });

  it('өөр tenant-ийн мөр орохгүй (ижил unit_id ч); өөр tenant-ийн машин → 404', async () => {
    const a = unit(small, 2);
    const page = (await app.get(`/v1/units/${a.id}/track?${window()}`, user(small, 'owner'))).json() as Page;
    expect(page.data.map((d) => d.position.lat)).not.toContain(10);
    const res = await app.get(`/v1/units/${unit(medium, 2).id}/track?${window()}`, user(small, 'owner'));
    expect(res.statusCode).toBe(404);
  });

  it('буруу цонх, cursor, параметр → 400', async () => {
    const a = unit(small, 2);
    const o = user(small, 'owner');
    const wide = `from=2026-01-01T00:00:00Z&to=2026-03-01T00:00:00Z`;
    expect((await app.get(`/v1/units/${a.id}/track?${wide}`, o)).statusCode).toBe(400);
    expect((await app.get(`/v1/units/${a.id}/track?${window()}&after=xx`, o)).statusCode).toBe(400);
    expect((await app.get(`/v1/units/${a.id}/track?${window()}&limit=10001`, o)).statusCode).toBe(400);
    expect((await app.get(`/v1/units/${a.id}/track?${window()}&include_invalid=yes`, o)).statusCode).toBe(400);
    expect((await app.get(`/v1/units/not-a-uuid/track?${window()}`, o)).statusCode).toBe(400);
  });

  it('ClickHouse унтарсан → 503', async () => {
    const a = unit(small, 2);
    const res = await chDown.get(`/v1/units/${a.id}/track?${window()}`, user(small, 'owner'));
    expect(res.statusCode).toBe(503);
  });
});

describe('GET /v1/units/{unit_id}/track/matched', () => {
  const url = (): string => `/v1/units/${unit(small, 2).id}/track/matched?${window()}`;

  it('тааруулсан хэрчим; үйлчилгээнд зөвхөн координат, цаг явна', async () => {
    asked.length = 0;
    const res = await app.get(url(), user(small, 'viewer'));
    expect(res.statusCode).toBe(200);
    const page = res.json() as {
      data: { matched: boolean; coordinates: number[][]; points: { device_time: string; index: number }[] }[];
      next_cursor: string | null;
    };
    expect(page.next_cursor).toBeNull();
    expect(page.data).toHaveLength(1);
    expect(page.data[0]?.matched).toBe(true);
    expect(page.data[0]?.points.map((p) => p.device_time)).toEqual([0, 1, 2, 4, 5].map(iso));
    expect(asked).toHaveLength(1);
    expect(asked[0]?.path).toBe('/trace_attributes');
    expect(Object.keys(asked[0]?.body.shape[0] ?? {}).sort()).toEqual(['lat', 'lon', 'time']);
    expect(JSON.stringify(asked[0]?.body)).not.toContain(small.tenant.id);
  });

  it('зам олдоогүй → GPS-ээр; үйлчилгээ гэмтсэн, унтарсан → 503, `/track` хэвийн', async () => {
    try {
      reply = { status: 400, body: { error_code: 444, error: 'no match' } };
      const page = (await app.get(url(), user(small, 'owner'))).json() as { data: { matched: boolean }[] };
      expect(page.data.map((d) => d.matched)).toEqual([false]);
      reply = { status: 500, body: { error_code: 599 } };
      expect((await app.get(url(), user(small, 'owner'))).statusCode).toBe(503);
      reply = { status: 200, body: { shape: '' } };
      expect((await app.get(url(), user(small, 'owner'))).statusCode).toBe(503);
    } finally {
      reply = null;
    }
    expect((await chDown.get(url(), user(small, 'owner'))).statusCode).toBe(503);
    const down = await startApp({ VALHALLA_URL: 'http://127.0.0.1:1' });
    try {
      expect((await down.get(url(), user(small, 'owner'))).statusCode).toBe(503);
      expect((await down.get(url().replace('/matched', ''), user(small, 'owner'))).statusCode).toBe(200);
    } finally {
      await down.close();
    }
  });

  it('буруу limit → 400', async () => {
    expect((await app.get(`${url()}&limit=10`, user(small, 'owner'))).statusCode).toBe(400);
  });
});
