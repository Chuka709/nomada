// API түлхүүр (docs/16, ADR-0021 §8): удирдах, нэвтрэх, scope, IP, бүлэг, солих, цуцлах, хурд; TMS-ийн урсгал;
// захиалгын webhook (`notify` процессоор local хүлээн авагч руу).
import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import type { ApiKeyUsage, ApiKeyView } from '../../src/api-keys/api-keys.controller';
import { hashApiKey, newApiKey } from '../../src/auth/api-key';
import { KEY_LIMIT } from '../../src/auth/rate-limiter';
import { createPool } from '../../src/db/pool';
import { type Notifier, startNotifier } from '../../src/notify/notifier';
import { loadNotifyEnv } from '../../src/notify/notify-env';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp } from './helpers/app';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const t = buildSeed().find((s) => s.groups.length > 2) as TenantSeed;
const SECRET = Buffer.alloc(32, 6).toString('base64');
const user = (login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const boss = user('owner');
const dispatcher = user('dispatcher');
const dropoff = { address: 'int БЗД 26-р хороо', location: { lat: 47.91, lon: 106.95 } };

let api: TestApp;
let owner: Pool;
let n = 0;
type Made = { api_key: ApiKeyView; key: string };
const make = async (body: object = {}): Promise<Made> => {
  n += 1;
  const r = await api.post('/v1/api-keys', boss, { name: `int ${String(n)}`, scopes: ['orders:read', 'orders:write'], ...body });
  expect(r.statusCode, r.rawPayload.toString()).toBe(201);
  return r.json() as Made;
};
const as = (key: string, extra: Record<string, string> = {}) => ({ 'x-api-key': key, ...extra });
const list = (key: string) => api.get('/v1/orders', undefined, as(key));
const batch = (key: string, items: object[], extra: object = {}) =>
  api.post('/v1/orders/batch', undefined, { items, ...extra }, as(key));
const code = (r: { json(): unknown }) => (r.json() as { code: string }).code;

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  api = await startApp({ WEBHOOK_SECRET_KEY: SECRET, WEBHOOK_ALLOW_LOCAL: 'true' });
}, 300_000);
beforeEach(async () => {
  await owner.query('UPDATE api_keys SET revoked_at = now() WHERE revoked_at IS NULL');
});
afterAll(async () => {
  await owner.query('DELETE FROM alert_deliveries');
  await owner.query('DELETE FROM webhooks');
  await owner.query('DELETE FROM route_stop_orders');
  await owner.query('DELETE FROM order_events');
  await owner.query('DELETE FROM orders');
  await owner.query('DELETE FROM routes');
  await owner.query('DELETE FROM api_keys');
  await api.close();
  await owner.end();
});

describe('/v1/api-keys', () => {
  it('үүсгэх: түлхүүр нэг л удаа харагдана, санд зөвхөн hash', async () => {
    const { api_key: k, key } = await make({ allowed_ips: ['10.0.0.5/24', '192.168.1.7', '2001:db8::1'], scopes: ['orders:write', 'orders:read'] });
    expect(key).toMatch(/^nmd_[\w-]{64}$/);
    expect(k).toMatchObject({ hint: key.slice(-4), scopes: ['orders:read', 'orders:write'], groups: null, status: 'active', last_used_at: null, created_by: boss.displayName });
    expect([...k.allowed_ips].sort()).toEqual(['10.0.0.0/24', '192.168.1.7', '2001:db8::1']);
    const shown = JSON.stringify((await api.get('/v1/api-keys', boss)).json());
    expect(shown).toContain(k.id);
    expect(shown).not.toContain(key);
    const { rows } = await owner.query<{ h: Buffer; j: string }>('SELECT key_hash AS h, to_jsonb(k)::text AS j FROM api_keys k WHERE id = $1', [k.id]);
    expect(rows[0]?.h.equals(hashApiKey(key))).toBe(true);
    expect(rows[0]?.j).not.toContain(key.slice(4, 40));
  });

  it('эрх: users.manage-гүй хүн, буруу утга, давхардсан нэр', async () => {
    const { api_key: k } = await make({ name: 'int Давхар' });
    const path = `/v1/api-keys/${k.id}`;
    expect((await api.get('/v1/api-keys', dispatcher)).statusCode).toBe(403);
    expect((await api.post('/v1/api-keys', dispatcher, { name: 'x', scopes: ['orders:read'] })).statusCode).toBe(403);
    expect((await api.patch(path, dispatcher, { name: 'x' })).statusCode).toBe(403);
    expect((await api.post(`${path}/rotate`, dispatcher, {})).statusCode).toBe(403);
    expect((await api.delete(path, dispatcher)).statusCode).toBe(403);
    expect((await api.post('/v1/api-keys', boss, { name: 'int Давхар', scopes: ['orders:read'] })).statusCode).toBe(409);
    for (const b of [
      { name: '', scopes: ['orders:read'] },
      { name: 'x', scopes: [] },
      { name: 'x', scopes: ['users:manage'] },
      { name: 'x', scopes: ['orders:read'], allowed_ips: ['localhost'] },
      { name: 'x', scopes: ['orders:read'], expires_at: '2020-01-01T00:00:00Z' },
      { name: 'x', scopes: ['orders:read'], group_ids: [] },
      { name: 'x', scopes: ['orders:read'], group_ids: ['00000000-0000-4000-8000-000000000000'] },
    ]) expect((await api.post('/v1/api-keys', boss, b)).statusCode, JSON.stringify(b)).toBe(400);
    expect((await api.patch(path, boss, {})).statusCode).toBe(400);
  });

  it('засах: өгөөгүй талбар хэвээр; бүлэг солигдоно', async () => {
    const g = t.groups[0]?.id ?? '';
    const { api_key: k } = await make({ group_ids: [g], allowed_ips: ['127.0.0.1'] });
    expect(k.groups).toEqual([{ id: g, name: t.groups[0]?.name }]);
    const a = (await api.patch(`/v1/api-keys/${k.id}`, boss, { name: 'int Шинэ' })).json();
    expect(a).toMatchObject({ name: 'int Шинэ', groups: [{ id: g }], allowed_ips: ['127.0.0.1'] });
    expect((await api.patch(`/v1/api-keys/${k.id}`, boss, { group_ids: null, allowed_ips: [] })).json()).toMatchObject({ groups: null, allowed_ips: [] });
  });
});

describe('түлхүүрээр нэвтрэх', () => {
  it('scope-той endpoint л нээгдэнэ; бусад бүх endpoint хаалттай', async () => {
    const { key } = await make({ scopes: ['orders:read'] });
    const ok = await list(key);
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['ratelimit-limit']).toBe(String(KEY_LIMIT));
    const w = await batch(key, [{ external_id: 'x', dropoff }]);
    expect([w.statusCode, code(w)]).toEqual([403, 'api_key_scope']);
    for (const url of ['/v1/me', '/v1/routes', '/v1/units/00000000-0000-4000-8000-000000000000/messages', '/v1/webhooks', '/v1/api-keys', '/v1/reports/runs']) {
      const r = await api.get(url, undefined, as(key));
      expect([r.statusCode, code(r)], url).toEqual([403, 'api_key_not_supported']);
    }
  });

  it('буруу, цуцалсан, хугацаа дууссан, 90 хоног ашиглаагүй, token-той хамт → 401', async () => {
    const { api_key: k, key } = await make();
    expect((await list('nmd_x')).statusCode).toBe(401);
    expect((await list(newApiKey(t.tenant.id).key)).statusCode).toBe(401);
    expect((await api.get('/v1/orders', boss, as(key))).statusCode).toBe(401);
    // Түлхүүрийг өөр байгууллагын id-тай угсарсан.
    const other = buildSeed().find((s) => s.tenant.id !== t.tenant.id)?.tenant.id ?? '';
    const raw = Buffer.from(key.slice(4), 'base64url');
    Buffer.from(other.replaceAll('-', ''), 'hex').copy(raw);
    expect((await list(`nmd_${raw.toString('base64url')}`)).statusCode).toBe(401);
    const set = (sql: string) => owner.query(`UPDATE api_keys SET ${sql} WHERE id = '${k.id}'`);
    await set(`expires_at = now() - interval '1 second'`);
    expect((await list(key)).statusCode).toBe(401);
    // Хугацаа нь дууссаныг солиход ажиллахгүй түлхүүр гарахгүй; сунгасны дараа хуучин нь ажиллана.
    expect((await api.post(`/v1/api-keys/${k.id}/rotate`, boss, {})).statusCode).toBe(409);
    await api.patch(`/v1/api-keys/${k.id}`, boss, { expires_at: new Date(Date.now() + 86_400_000).toISOString() });
    expect((await list(key)).statusCode).toBe(200);
    await set(`expires_at = NULL, renewed_at = now() - interval '91 days', last_used_at = now() - interval '91 days'`);
    expect((await list(key)).statusCode).toBe(401);
    expect(((await api.get('/v1/api-keys', boss)).json() as { data: ApiKeyView[] }).data[0]?.status).toBe('idle');
    const fresh = (await api.post(`/v1/api-keys/${k.id}/rotate`, boss, {})).json() as Made;
    expect((await list(fresh.key)).statusCode).toBe(200);
    expect((await api.delete(`/v1/api-keys/${k.id}`, boss)).statusCode).toBe(204);
    expect((await list(fresh.key)).statusCode).toBe(401);
    expect((await api.delete(`/v1/api-keys/${k.id}`, boss)).statusCode).toBe(404);
    expect((await api.patch(`/v1/api-keys/${k.id}`, boss, { name: 'x' })).statusCode).toBe(404);
  });

  it('солих: хуучин нь 7 хоног зэрэг ажиллана, алдагдсан бол шууд хүчингүй', async () => {
    const { api_key: k, key } = await make();
    const b = (await api.post(`/v1/api-keys/${k.id}/rotate`, boss, {})).json() as Made;
    expect(Date.parse(b.api_key.previous_expires_at ?? '') - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
    expect((await list(key)).statusCode).toBe(200);
    expect((await list(b.key)).statusCode).toBe(200);
    const c = (await api.post(`/v1/api-keys/${k.id}/rotate`, boss, { keep_previous: false })).json() as Made;
    expect([(await list(key)).statusCode, (await list(b.key)).statusCode, (await list(c.key)).statusCode]).toEqual([401, 401, 200]);
  });

  it('IP жагсаалт; X-Forwarded-For-оор тойрохгүй; сүүлд ашигласан нь үлдэнэ', async () => {
    const { api_key: k, key } = await make({ allowed_ips: ['203.0.113.0/24'] });
    const r = await api.get('/v1/orders', undefined, as(key, { 'x-forwarded-for': '203.0.113.9' }));
    expect([r.statusCode, code(r)]).toEqual([403, 'api_key_ip']);
    await api.patch(`/v1/api-keys/${k.id}`, boss, { allowed_ips: ['127.0.0.0/8'] });
    expect((await list(key)).statusCode).toBe(200);
    const [row] = ((await api.get('/v1/api-keys', boss)).json() as { data: ApiKeyView[] }).data;
    expect(row).toMatchObject({ last_used_ip: '127.0.0.1' });
    expect(Date.now() - Date.parse(row?.last_used_at ?? '')).toBeLessThan(60_000);
  });

  it('хурд: 10 секундэд хязгаараас хэтэрвэл 429, өөр түлхүүрт нөлөөлөхгүй', async () => {
    const [a, b] = [await make(), await make()];
    const codes: number[] = [];
    let last;
    // Цонх дундуур солигдож болно: нэг цонхонд заавал хэтэртэл.
    for (let i = 0; i < 2 * KEY_LIMIT + 20 && !codes.includes(429); i += 20) {
      const rs = await Promise.all(Array.from({ length: 20 }, () => list(a.key)));
      last = rs.find((r) => r.statusCode === 429);
      codes.push(...rs.map((r) => r.statusCode));
    }
    expect(codes).toContain(429);
    expect(Number(last?.headers['retry-after'])).toBeGreaterThan(0);
    expect((await list(b.key)).statusCode).toBe(200);
  }, 60_000);

  it('хэрэглээ: өдөр, хариуны кодоор; тоо нэмэгдэнэ, хуучин нь цэвэрлэгдэнэ; апп хаагдахад алдагдахгүй', async () => {
    const other = await startApp();
    const { api_key: k, key } = await make({ scopes: ['orders:read'], allowed_ips: ['127.0.0.0/8'] });
    const quiet = await make();
    const path = `/v1/api-keys/${k.id}`;
    const today = (await owner.query<{ d: string }>('SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM tenants WHERE id = $1', [t.tenant.id])).rows[0]?.d;
    await owner.query(
      `INSERT INTO api_key_usage SELECT $1, $2, $3::date - n, 200, 5 FROM unnest(ARRAY[29, 30, 200]) n`, [t.tenant.id, k.id, today]);
    const call = (url: string) => other.get(url, undefined, as(key));
    expect([(await call('/v1/orders')).statusCode, (await call('/v1/orders?limit=x')).statusCode, (await call('/v1/me')).statusCode]).toEqual([200, 400, 403]);
    await call('/v1/orders');
    await api.patch(path, boss, { allowed_ips: ['203.0.113.1'] });
    expect((await call('/v1/orders')).statusCode).toBe(403);
    await other.close();

    const u = (await api.get(`${path}/usage`, boss)).json() as ApiKeyUsage;
    expect(u.days).toHaveLength(30);
    expect(u.days[0]).toMatchObject({ requests: 5, errors: 0 });
    expect(u.days[1]).toMatchObject({ requests: 0, errors: 0 });
    expect(u.days.at(-1)).toEqual({ date: today, requests: 5, errors: 3 });
    expect(u.statuses).toEqual([{ status: 200, requests: 7 }, { status: 403, requests: 2 }, { status: 400, requests: 1 }]);
    expect(((await api.get(`${path}/usage?days=90`, boss)).json() as ApiKeyUsage).days).toHaveLength(90);
    expect((await owner.query('SELECT 1 FROM api_key_usage WHERE api_key_id = $1 AND day < now() - interval \'92 days\'', [k.id])).rowCount).toBe(0);
    const keys = ((await api.get('/v1/api-keys', boss)).json() as { data: ApiKeyView[] }).data;
    expect(keys.find((x) => x.id === k.id)?.usage_30d).toEqual({ requests: 10, errors: 3 });
    expect(keys.find((x) => x.id === quiet.api_key.id)?.usage_30d).toEqual({ requests: 0, errors: 0 });
    for (const q of ['days=0', 'days=91', 'days=x', 'x=1']) expect((await api.get(`${path}/usage?${q}`, boss)).statusCode, q).toBe(400);
    expect((await api.get(`${path}/usage`, dispatcher)).statusCode).toBe(403);
  }, 60_000);

  it('төлбөр хоцорсон байгууллага → 402', async () => {
    const { key } = await make();
    await owner.query(`UPDATE tenants SET status = 'soft_blocked' WHERE id = $1`, [t.tenant.id]);
    try {
      expect((await list(key)).statusCode).toBe(402);
    } finally {
      await owner.query(`UPDATE tenants SET status = 'active' WHERE id = $1`, [t.tenant.id]);
    }
  });
});

describe('TMS-ийн захиалга', () => {
  it('багцаар нэмж, дахин илгээхэд давхардахгүй; түүхэнд түлхүүрийн нэр; ажилтны нэр гадагш гарахгүй', async () => {
    const { api_key: k, key } = await make({ name: 'int TMS' });
    const items = [{ external_id: 'TMS-1', customer: 'Бат', dropoff }, { external_id: 'TMS-2', dropoff }];
    expect((await batch(key, items, { validate_only: true })).json()).toMatchObject({ data: [{ result: 'created', id: null }, {}] });
    const first = (await batch(key, items)).json() as { data: { id: string; result: string }[] };
    expect(first.data.map((x) => x.result)).toEqual(['created', 'created']);
    const again = (await batch(key, [{ ...items[0], customer: 'Дорж' }, { ...items[1] }])).json() as typeof first;
    expect(again.data.map((x) => x.result)).toEqual(['updated', 'unchanged']);
    expect(again.data.map((x) => x.id)).toEqual(first.data.map((x) => x.id));
    const id = first.data[0]?.id ?? '';
    const { rows } = await owner.query('SELECT o.created_by, e.source, e.actor_id, e.api_key_id FROM orders o JOIN order_events e ON e.order_id = o.id WHERE o.id = $1', [id]);
    expect(rows).toEqual([1, 2].map(() => ({ created_by: null, source: 'api', actor_id: null, api_key_id: k.id })));

    const no = await batch(key, [{ dropoff }]);
    expect(no.statusCode).toBe(422);
    expect((await api.post('/v1/orders', undefined, { dropoff }, as(key))).statusCode).toBe(400);

    await api.patch(`/v1/orders/${id}`, dispatcher, { note: 'int' });
    type Events = { events: { source: string; actor: string | null }[] };
    const seen = (await api.get(`/v1/orders/${id}`, dispatcher)).json() as Events;
    expect(seen.events.map((e) => e.actor)).toEqual([dispatcher.displayName, 'int TMS', 'int TMS']);
    const outside = await api.get(`/v1/orders/${id}`, undefined, as(key));
    expect((outside.json() as Events).events.map((e) => e.actor)).toEqual([null, 'int TMS', 'int TMS']);
    expect(outside.rawPayload.toString()).not.toContain(dispatcher.displayName);
  });

  it('зөвхөн цуцална: хүргэсэн гэж тэмдэглэхгүй, замд гарсныг өөрчлөхгүй', async () => {
    const { key } = await make();
    const r = (await batch(key, [{ external_id: 'TMS-3', dropoff }, { external_id: 'TMS-4', dropoff }])).json() as { data: { id: string }[] };
    const [a, b] = r.data.map((x) => x.id) as [string, string];
    const go = (id: string, status: string) => api.post(`/v1/orders/${id}/status`, undefined, { status }, as(key));
    expect((await go(a, 'delivered')).statusCode).toBe(403);
    expect((await go(a, 'cancelled')).json()).toMatchObject({ status: 'cancelled' });
    await api.post(`/v1/orders/${b}/status`, dispatcher, { status: 'in_progress' });
    expect((await go(b, 'cancelled')).statusCode).toBe(409);
    const moved = { ...dropoff, address: 'int өөр' };
    expect((await api.patch(`/v1/orders/${b}`, undefined, { dropoff: moved }, as(key))).statusCode).toBe(409);
    const bad = await batch(key, [{ external_id: 'TMS-4', dropoff: moved }]);
    expect(bad.statusCode).toBe(422);
  });

  it('бүлгээр хязгаарласан түлхүүр өөр машинд оноосон захиалгыг харахгүй', async () => {
    const g = t.groups.find((x) => t.members.some((m) => m.groupId === x.id)) ?? t.groups[0];
    const children = (id: string): string[] => [id, ...t.groups.filter((x) => x.parentId === id).flatMap((x) => children(x.id))];
    const inside = new Set(t.members.filter((m) => children(g?.id ?? '').includes(m.groupId)).map((m) => m.unitId));
    const mine = t.units.find((u) => inside.has(u.id) && u.status === 'active');
    const theirs = t.units.find((u) => !inside.has(u.id) && u.status === 'active');
    if (!g || !mine || !theirs) throw new Error('seed');
    const { key } = await make({ group_ids: [g.id] });
    const ids: string[] = [];
    for (const [i, u] of [mine, theirs].entries()) {
      const o = (await api.post('/v1/orders', boss, { external_id: `TMS-G${String(i)}`, dropoff })).json() as { id: string };
      ids.push(o.id);
      const { rows } = await owner.query<{ id: string }>(
        `INSERT INTO routes (tenant_id, unit_id, service_date, start_at) VALUES ($1, $2, '2026-12-23', now()) RETURNING id`,
        [t.tenant.id, u.id],
      );
      await owner.query(`UPDATE orders SET route_id = $2, status = 'assigned' WHERE id = $1`, [o.id, rows[0]?.id]);
    }
    const seen = (await api.get('/v1/orders?limit=1000', undefined, as(key))).json() as { data: { id: string }[] };
    expect(seen.data.map((x) => x.id)).toContain(ids[0]);
    expect(seen.data.map((x) => x.id)).not.toContain(ids[1]);
    expect((await api.get(`/v1/orders/${ids[0] ?? ''}`, undefined, as(key))).statusCode).toBe(200);
    expect((await api.get(`/v1/orders/${ids[1] ?? ''}`, undefined, as(key))).statusCode).toBe(404);
  });
});

describe('захиалгын webhook', () => {
  it('цуцалсан, хүргэсэн мэдээ гарын үсэгтэй, хувь хүний мэдээлэлгүй очно; дахин илгээнэ', async () => {
    const hits: { body: string; signature: string }[] = [];
    const server: Server = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString('utf8')));
      req.on('end', () => {
        hits.push({ body, signature: String(req.headers['x-signature']) });
        res.writeHead(200).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    let notifier: Notifier | undefined;
    try {
      const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/tms`;
      expect((await api.post('/v1/webhooks', boss, { name: 'x', url, events: [] })).statusCode).toBe(400);
      expect((await api.post('/v1/webhooks', boss, { name: 'x', url, events: ['unit.online'] })).statusCode).toBe(400);
      const made = (await api.post('/v1/webhooks', boss, { name: 'TMS', url, events: ['order.delivered', 'order.status_changed'] })).json() as {
        webhook: { id: string; events: string[] };
        secret: string;
      };
      expect(made.webhook.events).toEqual(['order.status_changed', 'order.delivered']);
      const o = (await api.post('/v1/orders', dispatcher, { external_id: 'TMS-W', customer: 'Нууц Нэр', phone: '99112233', dropoff })).json() as { id: string };
      await api.post(`/v1/orders/${o.id}/status`, dispatcher, { status: 'delivered', note: 'нууц тэмдэглэл' });
      notifier = await startNotifier(
        loadNotifyEnv({
          NOTIFY_DATABASE_URL: inject('notifyUrl'), NOTIFY_PORT: '0', NOTIFY_POLL_MS: '50',
          WEBHOOK_SECRET_KEY: SECRET, WEBHOOK_ALLOW_LOCAL: 'true', WEB_URL: 'http://localhost:3000',
        }),
        () => undefined,
      );
      await vi.waitFor(() => { expect(hits).toHaveLength(2); }, { timeout: 15_000, interval: 50 });
      const got = hits.map((h) => JSON.parse(h.body) as Record<string, unknown>).sort((a, b) => Number(a.sequence) - Number(b.sequence));
      expect(got.map((x) => x.type)).toEqual(['order.status_changed', 'order.delivered']);
      expect(got[0]).toMatchObject({
        late: false, source: 'user', unit: null,
        order: { id: o.id, external_id: 'TMS-W', status: 'delivered', previous_status: 'new', attempt: 1, reason: null },
      });
      for (const h of hits) {
        expect(h.body).not.toMatch(/Нууц|нууц|99112233|хороо/);
        const [, at, v1] = /^t=(\d+),v1=([0-9a-f]+)$/.exec(h.signature) ?? [];
        expect(createHmac('sha256', made.secret).update(`${String(at)}.${h.body}`).digest('hex')).toBe(v1);
      }
      const path = `/v1/webhooks/${made.webhook.id}/deliveries`;
      type Log = { data: { id: string; event: string; status: string; alert: null; order: { external_id: string } }[] };
      const log = await vi.waitFor(async () => {
        const l = (await api.get(path, boss)).json() as Log;
        expect(l.data.map((d) => d.status)).toEqual(['sent', 'sent']);
        return l;
      }, { timeout: 5_000 });
      expect(log.data[0]).toMatchObject({ alert: null, order: { external_id: 'TMS-W', status: 'delivered' } });
      expect((await api.post(`${path}/${log.data[0]?.id ?? ''}/retry`, boss)).statusCode).toBe(202);
      await vi.waitFor(() => { expect(hits).toHaveLength(3); }, { timeout: 15_000, interval: 50 });
    } finally {
      await notifier?.close();
      server.closeAllConnections();
      server.close();
    }
  }, 60_000);
});
