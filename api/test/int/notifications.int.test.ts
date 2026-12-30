// Анхааруулгын хүргэлт (M02, ADR-0019 §7): тохиргооны API → анхааруулга → notify процесс → local хуурамч SMTP, Telegram,
// webhook хүлээн авагч. Гадагш нэг ч мессеж явахгүй.
import { createHmac, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo, Server as TcpServer } from 'node:net';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createPool } from '../../src/db/pool';
import { type Notifier, startNotifier } from '../../src/notify/notifier';
import { vapidPublicKey } from '../../src/notify/push-sender';
import { loadNotifyEnv } from '../../src/notify/notify-env';
import { buildSeed, type SeedUnit, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { type Browser, startFakePush } from './helpers/fake-push';
import { startApp, type TestApp, type TestUser } from './helpers/app';
import { fakeSmtp } from './helpers/fake-smtp';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const t = buildSeed().find((s) => s.groups.length > 2) as TenantSeed;
const KEY = Buffer.alloc(32, 5).toString('base64');
const ME = '/v1/me/notifications';
const PRIVATE = randomBytes(32).toString('base64url');
const PUBLIC = vapidPublicKey(PRIVATE).toString('base64url');
const user = (login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const boss = user('owner');
const limited = user('viewer');

let api: TestApp;
let bare: TestApp;
let owner: Pool;
let push: Awaited<ReturnType<typeof startFakePush>>;
let notifier: Notifier;
let seen: SeedUnit;
let hidden: SeedUnit;
let rule: string;

interface Hit {
  path: string;
  headers: Record<string, unknown>;
  body: string;
}
const mails: string[] = [];
const hits: Hit[] = [];
const chats: { chat_id: string; text: string }[] = [];
const updates: unknown[] = [];
let hookStatus = 200;
let chatStatus = 200;
let smtp: TcpServer;
let hook: Server;
let telegram: Server;
const port = (s: { address(): unknown }): string => String((s.address() as AddressInfo).port);
const listen = (s: Server | TcpServer): Promise<void> => new Promise((r) => s.listen(0, '127.0.0.1', r));

const read = (handler: (body: string, path: string, headers: Record<string, unknown>) => [number, unknown]): Server =>
  createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString('utf8')));
    req.on('end', () => {
      const [status, reply] = handler(body, req.url ?? '', req.headers);
      res.writeHead(status, { 'content-type': 'application/json', location: 'http://127.0.0.1:1/' }).end(JSON.stringify(reply));
    });
  });

let n = 0;
async function fire(unit: SeedUnit, severity = 'warning'): Promise<string> {
  n += 1;
  const id = `0a2e0000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  await owner.query(
    `INSERT INTO alerts (tenant_id, id, rule_id, rule_version, rule_name, severity, unit_id, started_at, fired_at,
                         latitude, longitude, max_speed_kmh, sensors, message, late)
     VALUES ($1, $2, $3, 1, 'Хурд', $4, $5, date_trunc('second', now()), now(), 47.912345, 106.912345, 96,
             '[{"name":"Тэжээл","kind":"voltage","unit":"В","op":"below","limit":22,"value":21.4}]', 'Гараж орчимд 96 км/ц', false)`,
    [t.tenant.id, id, rule, severity, unit.id],
  );
  return id;
}
const soon = (check: () => void | Promise<void>): Promise<void> => vi.waitFor(check, { timeout: 15_000, interval: 50 });
interface Me {
  email: { address: string; enabled: boolean; last_test: { status: string } | null };
  telegram: { available: boolean; linked: boolean; name: string | null; enabled: boolean };
  min_severity: string;
  quiet_hours: { from: string; to: string } | null;
  timezone: string;
}
const me = async (who = boss): Promise<Me> => (await api.get(ME, who)).json() as Me;
const settings = (x: object = {}) => ({ email_enabled: true, telegram_enabled: false, min_severity: 'warning', quiet_hours: null, ...x });
interface Hook {
  id: string;
  enabled: boolean;
  url: string;
}
const newHook = async (x: object = {}): Promise<{ webhook: Hook; secret: string }> => {
  const r = await api.post('/v1/webhooks', boss, { name: 'ERP', url: `http://127.0.0.1:${port(hook)}/erp`, ...x });
  expect(r.statusCode, JSON.stringify(r.json())).toBe(201);
  return r.json() as { webhook: Hook; secret: string };
};

async function clean(): Promise<void> {
  await owner.query('DELETE FROM alert_deliveries');
  await owner.query('DELETE FROM webhooks');
  await owner.query('DELETE FROM user_notification_settings');
  await owner.query('DELETE FROM user_push_devices');
  await owner.query('DELETE FROM alerts');
}

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  push = await startFakePush();
  api = await startApp({ VAPID_PUBLIC_KEY: PUBLIC, PUSH_ALLOW_LOCAL: 'true', TELEGRAM_BOT_USERNAME: 'nomada_test_bot', WEBHOOK_SECRET_KEY: KEY, WEBHOOK_ALLOW_LOCAL: 'true' });
  bare = await startApp();
  const mine = ((await api.get('/v1/units?limit=1000&fields=id', limited)).json() as { data: { id: string }[] }).data;
  const visible = new Set(mine.map((u) => u.id));
  const alive = t.units.filter((u) => u.status === 'active');
  seen = alive.find((u) => visible.has(u.id)) as SeedUnit;
  hidden = alive.find((u) => !visible.has(u.id)) as SeedUnit;
  const made = await api.post('/v1/alert-rules', boss, {
    name: 'Хурд', severity: 'warning', match: 'all', conditions: [{ type: 'speed', over_kmh: 80 }], scope: { all: true },
    schedule: null, min_duration_s: 0, cooldown_s: 0,
  });
  rule = (made.json() as { id: string }).id;

  smtp = fakeSmtp(mails);
  hook = read((body, path, headers) => {
    hits.push({ path, headers, body });
    return [hookStatus, {}];
  });
  telegram = read((body, path) => {
    if (path.endsWith('/getUpdates')) return [200, { ok: true, result: updates.splice(0) }];
    if (chatStatus !== 200) return [chatStatus, { ok: false, description: 'Forbidden: bot was blocked by the user' }];
    chats.push(JSON.parse(body) as { chat_id: string; text: string });
    return [200, { ok: true, result: {} }];
  });
  await Promise.all([listen(smtp), listen(hook), listen(telegram)]);
  await clean();
  notifier = await startNotifier(
    loadNotifyEnv({
      NOTIFY_DATABASE_URL: inject('notifyUrl'),
      NOTIFY_PORT: '0',
      NOTIFY_POLL_MS: '50',
      NOTIFY_SEND_TIMEOUT_MS: '2000',
      WEB_URL: 'http://localhost:3000',
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: port(smtp),
      TELEGRAM_BOT_TOKEN: '1:test',
      TELEGRAM_API_URL: `http://127.0.0.1:${port(telegram)}`,
      WEBHOOK_SECRET_KEY: KEY,
      WEBHOOK_ALLOW_LOCAL: 'true',
      VAPID_PRIVATE_KEY: PRIVATE,
      VAPID_SUBJECT: 'https://nomada.test',
      PUSH_ALLOW_LOCAL: 'true',
    }),
    () => undefined,
  );
}, 300_000);
beforeEach(async () => {
  await clean();
  for (const x of [mails, hits, chats, updates]) x.length = 0;
  hookStatus = 200;
  chatStatus = 200;
  push.hits.length = 0;
  push.reply.status = 201;
});
afterAll(async () => {
  await notifier.close();
  await push.close();
  await clean();
  await owner.query('DELETE FROM alert_rule_versions');
  await owner.query('DELETE FROM alert_rules');
  await api.close();
  await bare.close();
  for (const s of [hook, telegram]) s.closeAllConnections();
  await Promise.all([smtp, hook, telegram].map((s) => new Promise((r) => s.close(r))));
  await owner.end();
});

describe('миний мэдэгдэл', () => {
  it('анхдагч нь унтраалттай; хадгална; буруу утга 400', async () => {
    expect(await me()).toMatchObject({
      email: { address: boss.email, enabled: false, last_test: null },
      telegram: { available: true, linked: false, enabled: false },
      min_severity: 'warning',
      quiet_hours: null,
    });
    const body = settings({ min_severity: 'critical', quiet_hours: { from: '22:00', to: '07:30' } });
    expect((await api.put(ME, boss, body)).json()).toMatchObject({
      email: { enabled: true }, min_severity: 'critical', quiet_hours: { from: '22:00', to: '07:30' },
    });
    expect((await me(limited)).email.enabled).toBe(false);
    for (const bad of [
      settings({ min_severity: 'x' }),
      settings({ quiet_hours: { from: '24:00', to: '07:00' } }),
      settings({ quiet_hours: { from: '07:00', to: '07:00' } }),
      settings({ email: 'other@x.mn' }),
      {},
    ]) {
      expect((await api.put(ME, boss, bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect((await api.put(ME, boss, settings({ telegram_enabled: true }))).statusCode).toBe(422);
  });

  it('и-мэйл: зөвхөн идэвхжүүлсэн, машиныг хардаг хүнд; анхааруулганд хүргэлт харагдана', async () => {
    await api.put(ME, boss, settings());
    await api.put(ME, limited, settings());
    const id = await fire(hidden);
    await soon(() => { expect(mails).toHaveLength(1); });
    expect(mails[0]).toContain(boss.email);
    expect(mails[0]).toContain('Auto-Submitted: auto-generated');
    const other = await fire(seen);
    await soon(() => { expect(mails).toHaveLength(3); });
    await soon(async () => {
      const d = (await api.get(`/v1/alerts/${id}`, boss)).json() as { deliveries: unknown[] };
      expect(d.deliveries).toMatchObject([{ channel: 'email', status: 'sent', recipient: boss.displayName, error: null }]);
    });
    await soon(async () => {
      const all = (await api.get(`/v1/alerts/${other}`, boss)).json() as { deliveries: unknown[] };
      expect(all.deliveries).toHaveLength(2);
    });
    const own = (await api.get(`/v1/alerts/${other}`, limited)).json() as { deliveries: { recipient: string }[] };
    expect(own.deliveries.map((d) => d.recipient)).toEqual([limited.displayName]);
  });

  it('хүлээн авагчийн хэлээр: `languages` функцтэй байгууллагад, хэлээ сольсны дараа шууд', async () => {
    const staff = 'fa000000-0000-7000-8000-000000000033';
    await owner.query(`INSERT INTO platform.staff (id, idp_subject, email, display_name, role) VALUES ($1, 'kc-mail-lang', 'mail-lang@staff.test', 'x', 'super_admin') ON CONFLICT DO NOTHING`, [staff]);
    await owner.query(`INSERT INTO tenant_flags (tenant_id, flag, enabled_by) VALUES ($1, 'languages', $2)`, [t.tenant.id, staff]);
    await owner.query(`UPDATE users SET language = 'en' WHERE id = $1`, [limited.id]);
    try {
      for (const who of [limited, boss]) {
        await api.put(ME, who, settings());
        expect((await api.post(`${ME}/test`, who, { channel: 'email' })).statusCode).toBe(202);
      }
      await soon(() => { expect(mails).toHaveLength(2); });
      const to = (email: string): string => mails.find((m) => m.includes(email)) ?? '';
      expect(to(limited.email)).toContain('Subject: Test notification');
      expect(to(boss.email)).not.toContain('Test notification');
    } finally {
      await owner.query(`DELETE FROM tenant_flags WHERE tenant_id = $1 AND flag = 'languages'`, [t.tenant.id]);
      await owner.query('UPDATE users SET language = NULL WHERE id = $1', [limited.id]);
    }
  });

  it('туршилт: үр дүн харагдана, 15 с-д нэг', async () => {
    expect((await api.post(`${ME}/test`, boss, { channel: 'email' })).statusCode).toBe(202);
    await soon(async () => { expect((await me()).email.last_test).toMatchObject({ status: 'sent' }); });
    expect(mails).toHaveLength(1);
    expect((await api.post(`${ME}/test`, boss, { channel: 'email' })).statusCode).toBe(429);
    expect((await api.post(`${ME}/test`, boss, { channel: 'telegram' })).statusCode).toBe(409);
    expect((await api.post(`${ME}/test`, boss, { channel: 'webhook' })).statusCode).toBe(400);
  });

  it('Telegram: холбоос → /start → мэдэгдэл → bot хаавал салгаж, и-мэйлээр', async () => {
    const r = await api.post(`${ME}/telegram-link`, boss);
    expect(r.statusCode).toBe(201);
    const { url } = r.json() as { url: string };
    const code = new URL(url).searchParams.get('start') ?? '';
    expect(url.startsWith('https://t.me/nomada_test_bot?start=')).toBe(true);
    const { rows } = await owner.query<{ h: string }>(`SELECT encode(telegram_code_hash, 'escape') AS h FROM user_notification_settings`);
    expect(rows[0]?.h).not.toContain(code);
    updates.push({ update_id: 5, message: { text: `/start ${code}`, chat: { id: 77, type: 'private', first_name: 'Бат' } } });
    await soon(async () => { expect((await me()).telegram).toMatchObject({ linked: true, name: 'Бат', enabled: true }); });
    await soon(() => { expect(chats).toHaveLength(1); });
    for (const telegram_enabled of [false, true]) {
      const saved = await api.put(ME, boss, settings({ email_enabled: false, telegram_enabled }));
      expect(saved.statusCode).toBe(200);
      expect((saved.json() as Me).telegram).toMatchObject({ linked: true, enabled: telegram_enabled });
    }
    await fire(seen);
    await soon(() => { expect(chats).toHaveLength(2); });
    expect(String(chats[1]?.chat_id)).toBe('77');
    expect(chats[1]?.text).toContain('Хурд');
    expect(chats[1]?.text).not.toContain('47.9');
    chatStatus = 403;
    await fire(seen);
    await soon(() => { expect(mails).toHaveLength(1); });
    expect((await me()).telegram).toMatchObject({ linked: false, enabled: false });
    expect((await api.delete(`${ME}/telegram-link`, boss)).statusCode).toBe(204);
    expect((await bare.post(`${ME}/telegram-link`, boss)).statusCode).toBe(503);
  });
});

describe('webhook', () => {
  it('түлхүүр нэг удаа харагдана, гарын үсэг таарна, солиход шинээр', async () => {
    const { webhook, secret } = await newHook({ include_location: true });
    expect(secret).toMatch(/^whsec_/);
    expect(JSON.stringify((await api.get('/v1/webhooks', boss)).json())).not.toContain('secret');
    const { rows } = await owner.query<{ s: Buffer }>('SELECT secret_encrypted AS s FROM webhooks');
    expect(rows[0]?.s.includes(secret)).toBe(false);
    const id = await fire(hidden);
    await soon(() => { expect(hits).toHaveLength(1); });
    const verify = (h: Hit | undefined, key: string): boolean => {
      const m = /^t=(\d+),v1=(\w+)$/.exec(String(h?.headers['x-signature']));
      return createHmac('sha256', key).update(`${m?.[1] ?? ''}.${h?.body ?? ''}`).digest('hex') === m?.[2];
    };
    expect(verify(hits[0], secret)).toBe(true);
    expect(JSON.parse(hits[0]?.body ?? '')).toMatchObject({
      type: 'alert.triggered', alert: { id, location: { lat: 47.912345 }, sensors: [{ name: 'Тэжээл', value: 21.4 }], message: 'Гараж орчимд 96 км/ц' }, unit: { id: hidden.id },
    });
    await owner.query(`UPDATE alerts SET ended_at = now() + interval '1 second' WHERE id = $1`, [id]);
    await soon(() => { expect(hits).toHaveLength(2); });
    const [a, b] = hits.map((h) => JSON.parse(h.body) as { type: string; sequence: number });
    expect(b?.type).toBe('alert.resolved');
    expect(b?.sequence).toBeGreaterThan(a?.sequence ?? Infinity);
    const rotated = ((await api.post(`/v1/webhooks/${webhook.id}/secret`, boss)).json() as { secret: string }).secret;
    expect((await api.post(`/v1/webhooks/${webhook.id}/test`, boss)).statusCode).toBe(202);
    await soon(() => { expect(hits).toHaveLength(3); });
    expect([verify(hits[2], secret), verify(hits[2], rotated)]).toEqual([false, true]);
  });

  it('алдаа (redirect-ийг дагахгүй), бүртгэл, гараар дахин илгээх', async () => {
    const { webhook } = await newHook();
    hookStatus = 302;
    await fire(seen);
    interface Row { id: string; status: string; attempts: number; response_code: number; error: string; next_attempt_at: string | null; alert: unknown }
    const log = async (): Promise<Row[]> =>
      ((await api.get(`/v1/webhooks/${webhook.id}/deliveries`, boss)).json() as { data: Row[] }).data;
    await soon(async () => {
      expect(await log()).toMatchObject([{ status: 'pending', attempts: 1, response_code: 302, error: 'http_status', alert: { rule_name: 'Хурд', unit_name: seen.name } }]);
    });
    expect(hits).toHaveLength(1);
    const id = (await log())[0]?.id ?? '';
    const retry = `/v1/webhooks/${webhook.id}/deliveries/${id}/retry`;
    expect((await api.post(retry, boss)).statusCode, 'дараалалд байгаа').toBe(404);
    await owner.query(`UPDATE alert_deliveries SET status = 'failed', finished_at = now()`);
    hookStatus = 204;
    expect((await api.post(retry, boss)).statusCode).toBe(202);
    await soon(async () => { expect(await log()).toMatchObject([{ status: 'sent', response_code: 204, error: null, next_attempt_at: null }]); });
    expect(hits[1]?.headers['x-event-id']).toBe(hits[0]?.headers['x-event-id']);
    await api.patch(`/v1/webhooks/${webhook.id}`, boss, { enabled: false });
    expect((await api.post(retry, boss)).statusCode).toBe(409);
  });

  it('шалгалт, хязгаар, эрх', async () => {
    const { webhook } = await newHook();
    const url = 'https://erp.example.mn/x';
    for (const [body, code] of [
      [{ name: 'B', url: 'http://erp.example.mn/x' }, 422],
      [{ name: 'B', url: 'https://169.254.169.254/' }, 422],
      [{ name: ' ', url }, 400],
      [{ name: 'B', url, x: 1 }, 400],
      [{ name: 'ERP', url }, 409],
    ] as const) {
      expect((await api.post('/v1/webhooks', boss, body)).statusCode, JSON.stringify(body)).toBe(code);
    }
    expect((await api.patch(`/v1/webhooks/${webhook.id}`, boss, {})).statusCode).toBe(400);
    expect((await api.patch(`/v1/webhooks/${webhook.id}`, boss, { url: 'https://10.0.0.1/' })).statusCode).toBe(422);
    await owner.query(`UPDATE webhooks SET enabled = false, auto_disabled_at = now(), failing_since = now(), consecutive_failures = 9`);
    expect((await api.patch(`/v1/webhooks/${webhook.id}`, boss, { enabled: true })).json()).toMatchObject({
      enabled: true, auto_disabled_at: null, failing_since: null,
    });
    for (let i = 2; i <= 10; i += 1) await newHook({ name: `H${String(i)}`, url });
    expect((await api.post('/v1/webhooks', boss, { name: 'H11', url })).statusCode).toBe(409);
    expect((await api.get('/v1/webhooks', limited)).statusCode).toBe(403);
    expect((await bare.post('/v1/webhooks', boss, { name: 'Z', url })).statusCode).toBe(503);
    expect((await api.delete(`/v1/webhooks/${webhook.id}`, boss)).statusCode).toBe(204);
    expect((await api.delete(`/v1/webhooks/${webhook.id}`, boss)).statusCode).toBe(404);
  });
});

describe('push', () => {
  const join = (as: TestUser, x: Browser, app = api) =>
    app.post(`${ME}/push-devices`, as, { endpoint: x.endpoint, p256dh: x.p256dh, auth: x.auth });
  interface Push { push: { public_key: string | null; devices: number; last_test: { status: string; error: string | null } | null } }
  const mine = async (as: TestUser = boss): Promise<Push['push']> => ((await api.get(ME, as)).json() as Push).push;
  const bodies = (x: Browser): { body: string; path: string }[] =>
    push.hits.filter((h) => x.endpoint.endsWith(h.path)).map((h) => JSON.parse(x.open(h.body)) as { body: string; path: string });

  it('асаах, давтах, өөр хүнд шилжих, унтраах, 10-ын хязгаар', async () => {
    const a = push.browser('a');
    expect(await mine()).toEqual({ public_key: PUBLIC, devices: 0, last_test: null });
    expect((await api.post(`${ME}/test`, boss, { channel: 'push' })).statusCode).toBe(409);
    const { id } = (await join(boss, a)).json() as { id: string };
    expect((await join(boss, a)).json()).toEqual({ id });
    expect((await mine()).devices).toBe(1);
    expect((await api.delete(`${ME}/push-devices/${id}`, limited)).statusCode).toBe(204);
    expect((await mine()).devices, 'бусдынхыг хасахгүй').toBe(1);
    await join(limited, a);
    expect([(await mine()).devices, (await mine(limited)).devices]).toEqual([0, 1]);
    expect((await api.delete(`${ME}/push-devices/${id}`, limited)).statusCode).toBe(204);
    expect((await mine(limited)).devices).toBe(0);
    for (let i = 0; i < 12; i += 1) await join(boss, push.browser(`n${String(i)}`));
    expect((await mine()).devices).toBe(10);
    expect((await api.delete(`${ME}/push-devices/x`, boss)).statusCode).toBe(400);
    for (const x of [{ endpoint: 'https://evil.test/x' }, { p256dh: 'AAAA' }]) {
      expect((await join(boss, { ...a, ...x })).statusCode).toBe(400);
    }
    expect((await join(boss, { ...a, endpoint: 'https://fcm.googleapis.com/x' }, bare)).statusCode).toBe(503);
  });

  it('анхааруулга бүх хөтөчид нь; эрхгүй машиныхыг илгээхгүй', async () => {
    const [a, b, c] = [push.browser('a'), push.browser('b'), push.browser('c')];
    await join(boss, a);
    await join(boss, b);
    await join(limited, c);
    await fire(hidden);
    await soon(() => { expect([bodies(a).length, bodies(b).length]).toEqual([1, 1]); });
    expect(bodies(a)[0]?.body).toContain(hidden.name);
    expect(bodies(a)[0]?.path).toMatch(/^\/alerts\?id=/);
    await fire(seen);
    await soon(() => { expect(bodies(c)).toHaveLength(1); });
    expect(bodies(c)[0]?.body).toContain(seen.name);
    expect(mails).toHaveLength(0);
  });

  it('туршилт; хөтөч дээрээ унтраасан бол төхөөрөмж хасагдаж, и-мэйл явахгүй', async () => {
    const a = push.browser('a');
    await join(boss, a);
    expect((await api.post(`${ME}/test`, boss, { channel: 'push' })).statusCode).toBe(202);
    await soon(async () => { expect((await mine()).last_test).toEqual({ status: 'sent', error: null }); });
    expect(bodies(a)[0]).toMatchObject({ test: true });
    push.reply.status = 410;
    await fire(seen);
    await soon(async () => { expect((await mine()).devices).toBe(0); });
    await soon(async () => {
      const { rows } = await owner.query<{ c: string; s: string; e: string }>(
        `SELECT channel AS c, status AS s, error AS e FROM alert_deliveries WHERE event = 'triggered'`);
      expect(rows).toEqual([{ c: 'push', s: 'failed', e: 'push_gone' }]);
    });
  });

  it('үйлчилгээ татгалзвал и-мэйлээр', async () => {
    await join(boss, push.browser('a'));
    push.reply.status = 403;
    await fire(seen);
    await soon(() => { expect(mails).toHaveLength(1); });
    expect((await mine()).devices).toBe(1);
  });
});

it('хяналт: /healthz, /metrics; буруу login-оор асахгүй', async () => {
  const get = async (p: string): Promise<[number, string]> => {
    const r = await fetch(`http://127.0.0.1:${String(notifier.port)}${p}`, { signal: AbortSignal.timeout(5000) });
    return [r.status, await r.text()];
  };
  expect(await get('/healthz')).toEqual([200, 'ok\n']);
  const [, text] = await get('/metrics');
  for (const m of ['notify_messages_total{channel="email",result="sent"}', 'notify_pending{channel="webhook"} 0', 'notify_database_up 1']) {
    expect(text).toContain(m);
  }
  const env = { NOTIFY_PORT: '0', WEB_URL: 'http://localhost:3000' };
  await expect(startNotifier(loadNotifyEnv({ ...env, NOTIFY_DATABASE_URL: inject('ownerUrl') }), () => undefined)).rejects.toThrow(/login/);
});
