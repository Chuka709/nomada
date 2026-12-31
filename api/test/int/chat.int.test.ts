// Чат (ADR-0022 §6): хоёр талын мессеж, давтан илгээлт, уншсан тэмдэг, зураг, захиалга, дохио, харагдах хүрээ.
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { decodeJwt } from 'jose';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { ChatView } from '../../src/chat/chat.controller';
import type { MessagePage, MessageView } from '../../src/chat/chat-data';
import { createPool } from '../../src/db/pool';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';
import { startApp, type TestApp, type TestUser } from './helpers/app';
import { type FakeIdp, startFakeIdp } from './helpers/fake-idp';

const seedOpts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const seeds = buildSeed();
const t = seeds.find((s) => s.groups.length > 2) as TenantSeed;
const other = seeds.find((s) => s.tenant.id !== t.tenant.id) as TenantSeed;
const user = (login: string, s = t) => {
  const u = s.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(login);
  return u;
};
const boss = user('owner');
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7)]);
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
const HOUR = 3_600_000;
type Page = MessagePage & { unread?: number; driver?: { reachable: boolean } };

let owner: Pool;
let api: TestApp;
let idp: FakeIdp;
let hub: Server;
const signals: { channels: string[]; data: unknown; key: unknown }[] = [];
let one: { id: string; as: TestUser };
let two: { id: string; as: TestUser };
let foreign: { id: string; as: TestUser };

const driver = async (phone: string, s: TenantSeed): Promise<{ id: string; as: TestUser }> => {
  const before = new Set(idp.users.keys());
  const as = user('owner', s);
  const { id } = (await api.post('/v1/drivers', as, { name: `Жолооч ${phone}`, phone })).json() as { id: string };
  const { token } = (await api.post(`/v1/drivers/${id}/app-access`, as)).json() as { token: string };
  expect((await api.post('/v1/driver-activation', undefined, { token, pin: '482917' })).statusCode).toBe(200);
  const sub = [...idp.users.keys()].find((k) => !before.has(k)) ?? '';
  return { id, as: { tenantId: s.tenant.id, idpSubject: sub, driver: true } };
};
const now = () => ({ written_at: ago(0), sent_at: ago(0) });
const say = (as: TestUser, body: object) => api.post('/v1/my/messages', as, { id: randomUUID(), body: 'Сайн байна уу', ...now(), ...body });
const tell = (id: string, body: object = {}, as: TestUser = boss) => api.post(`/v1/chats/${id}/messages`, as, { id: randomUUID(), body: 'За', ...body });
const mine = async (as: TestUser, q = ''): Promise<Page> => (await api.get(`/v1/my/messages${q}`, as)).json() as Page;
const chat = async (id: string, q = '', as: TestUser = boss): Promise<Page> => (await api.get(`/v1/chats/${id}/messages${q}`, as)).json() as Page;
const chats = async (as: TestUser = boss, q = ''): Promise<ChatView[]> => ((await api.get(`/v1/chats${q}`, as)).json() as { data: ChatView[] }).data;
const unread = async (as: TestUser = boss): Promise<number> => ((await api.get('/v1/chats/unread', as)).json() as { count: number }).count;
const order = async (): Promise<string> =>
  ((await api.post('/v1/orders', boss, { dropoff: { address: 'x', location: { lat: 47.9, lon: 106.9 } } })).json() as { id: string }).id;
const image = { 'content-type': 'image/jpeg' };

const clean = async () => {
  for (const s of [t, other]) {
    for (const x of ['order_events', 'route_stop_orders', 'orders', 'routes', 'drivers']) {
      await owner.query(`DELETE FROM ${x} WHERE tenant_id = $1`, [s.tenant.id]);
    }
  }
  await owner.query(`DELETE FROM users WHERE kind = 'driver'`);
};
beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, seedOpts);
  await clean();
  idp = await startFakeIdp();
  hub = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      signals.push({ ...(JSON.parse(raw) as { channels: string[]; data: unknown }), key: req.headers['x-api-key'] });
      res.end('{"result":{}}');
    });
  });
  await new Promise<void>((done) => hub.listen(0, '127.0.0.1', done));
  api = await startApp({
    ...idp.env,
    CENTRIFUGO_API_URL: `http://127.0.0.1:${String((hub.address() as AddressInfo).port)}`,
    CENTRIFUGO_API_KEY: 'hub-key',
  });
  one = await driver('88120001', t);
  two = await driver('88120002', t);
  foreign = await driver('88120003', other);
}, 300_000);
afterAll(async () => {
  await clean();
  await api.close();
  await idp.close();
  hub.close();
  await owner.end();
});

describe('яриа', () => {
  it('хоёр тал бичиж, нэг дараалалд харна; уншсан тэмдэг тал бүрд', async () => {
    expect(await mine(one.as)).toEqual({ data: [], more: false, read: { driver: 0, staff: 0 }, unread: 0 });
    const a = (await say(one.as, { body: '  Саатлаа  ' })).json() as MessageView;
    expect(a).toMatchObject({ seq: 1, sender: 'driver', author: null, body: 'Саатлаа', photo: false, order: null });
    expect(await unread()).toBe(1);
    expect(await chats()).toMatchObject([{ driver: { id: one.id, reachable: true }, last: { sender: 'driver', body: 'Саатлаа' }, unread: 1 }]);
    const b = (await tell(one.id)).json() as MessageView;
    expect(b).toMatchObject({ seq: 2, sender: 'staff', body: 'За' });
    expect(b.author).toBeTruthy();
    expect((await mine(one.as)).unread).toBe(1);
    expect((await chats())[0]?.last.seen).toBe(false);

    expect((await api.post(`/v1/chats/${one.id}/read`, boss, { seq: 1 })).statusCode).toBe(204);
    // Байхгүй хүртэл уншихгүй, буцаж багасахгүй.
    expect((await api.post('/v1/my/messages/read', one.as, { seq: 99 })).statusCode).toBe(204);
    expect((await api.post('/v1/my/messages/read', one.as, { seq: 1 })).statusCode).toBe(204);
    const page = await chat(one.id);
    expect(page.data.map((m) => m.seq)).toEqual([1, 2]);
    expect(page.read).toEqual({ driver: 2, staff: 1 });
    expect(await unread()).toBe(0);
    expect(await chats(boss, '?unread=true')).toEqual([]);
    expect((await chats())[0]?.last.seen).toBe(true);
    expect((await mine(one.as)).unread).toBe(0);
  });

  it('давтан илгээхэд нэг л мессеж; өөр хүний id ашиглахгүй', async () => {
    const id = randomUUID();
    const first = await say(two.as, { id, body: 'нэг' });
    const again = await say(two.as, { id, body: 'нэг' });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(first.json());
    expect((await mine(two.as)).data).toHaveLength(1);
    expect((await say(one.as, { id })).statusCode).toBe(409);
    expect((await tell(two.id, { id })).statusCode).toBe(409);
    // Зэрэг ирсэн ижил хүсэлт, зэрэг ирсэн олон мессеж.
    const same = randomUUID();
    const all = await Promise.all([...Array.from({ length: 4 }, () => say(two.as, { id: same })), ...Array.from({ length: 6 }, () => tell(two.id))]);
    expect(all.map((r) => r.statusCode)).toEqual(all.map(() => 200));
    expect((await mine(two.as)).data.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('хуудаслалт: сүүлийнх, өмнөх, шинэ', async () => {
    const seqs = async (q: string) => {
      const p = await chat(two.id, q);
      return [p.data.map((m) => m.seq), p.more];
    };
    expect(await seqs('?limit=3')).toEqual([[6, 7, 8], true]);
    expect(await seqs('?limit=3&before=3')).toEqual([[1, 2], false]);
    expect(await seqs('?limit=2&after=4')).toEqual([[5, 6], true]);
    expect(await seqs('?after=8')).toEqual([[], false]);
    expect((await api.get(`/v1/chats/${two.id}/messages?after=1&before=3`, boss)).statusCode).toBe(400);
    const first = (await api.get('/v1/chats?limit=1', boss)).json() as { data: ChatView[]; next_cursor: string };
    const next = (await api.get(`/v1/chats?limit=1&after=${first.next_cursor}`, boss)).json() as typeof first;
    expect([first.data[0]?.driver.id, next.data[0]?.driver.id, next.next_cursor]).toEqual([two.id, one.id, null]);
    expect((await api.get('/v1/chats?after=xx', boss)).statusCode).toBe(400);
    expect(await chats(boss, `?q=${encodeURIComponent('88120001')}`)).toHaveLength(1);
    expect(await chats(boss, '?q=%25')).toEqual([]);
    const unit = t.units[0];
    const plate = `?q=${encodeURIComponent((unit?.plateNumber ?? '').replace(/ /g, ''))}`;
    expect(await chats(boss, plate)).toEqual([]);
    expect((await api.post('/v1/driver-assignments', boss, { driver_id: one.id, unit_id: unit?.id })).statusCode).toBe(201);
    expect((await chats(boss, plate)).map((c) => c.driver.id)).toEqual([one.id]);
  });

  it('сүлжээгүй бичсэн нь бичсэн цагтайгаа, буруу цагтай утсыг засна', async () => {
    const late = (await say(one.as, { written_at: ago(2 * HOUR), sent_at: ago(0) })).json() as MessageView;
    expect(Date.parse(late.received_at) - Date.parse(late.written_at)).toBeGreaterThan(1.9 * HOUR);
    // Утасны цаг 5 цагаар түрүүлсэн, мессежийг сая бичсэн.
    const wrong = (await say(one.as, { written_at: ago(-5 * HOUR), sent_at: ago(-5 * HOUR) })).json() as MessageView;
    expect(Math.abs(Date.parse(wrong.received_at) - Date.parse(wrong.written_at))).toBeLessThan(60_000);
  });

  it('хоосон, урт, илүү талбартай бичвэр — 400', async () => {
    for (const body of ['', '   ', 'а'.repeat(2001)]) {
      expect((await say(one.as, { body })).statusCode).toBe(400);
      expect((await tell(one.id, { body })).statusCode).toBe(400);
    }
    expect((await tell(one.id, { sender: 'driver' })).statusCode).toBe(400);
  });
});

describe('зураг', () => {
  it('илгээж, нөгөө тал үзнэ; давтан илгээхэд ганц', async () => {
    const id = randomUUID();
    const q = `written_at=${encodeURIComponent(ago(0))}&sent_at=${encodeURIComponent(ago(0))}`;
    const sent = await Promise.all([1, 2].map(() => api.put(`/v1/my/messages/${id}?${q}`, one.as, JPEG, image)));
    expect(sent.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(sent[0]?.json()).toEqual(sent[1]?.json());
    expect(sent[0]?.json()).toMatchObject({ body: null, photo: true });
    // Өөр жолооч ижил ID-аар бичсэн ч энэ яриа, зургийг хөндөхгүй.
    const other = await api.put(`/v1/my/messages/${id}?${q}`, two.as, Buffer.concat([JPEG, Buffer.from('өөр')]), image);
    expect(other.statusCode).toBe(409);
    const got = await api.get(`/v1/chats/${one.id}/messages/${id}/photo`, boss);
    expect(got.rawPayload.equals(JPEG)).toBe(true);
    expect(got.headers).toMatchObject({ 'content-type': 'image/jpeg', 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=3600' });
    const back = randomUUID();
    expect((await api.put(`/v1/chats/${one.id}/messages/${back}`, boss, JPEG, image)).statusCode).toBe(200);
    expect((await api.get(`/v1/my/messages/${back}/photo`, one.as)).rawPayload.equals(JPEG)).toBe(true);
    expect((await api.get(`/v1/my/messages/${back}/photo`, two.as)).statusCode).toBe(404);
    expect((await api.get(`/v1/chats/${two.id}/messages/${back}/photo`, boss)).statusCode).toBe(404);
    expect((await api.put(`/v1/chats/${one.id}/messages/${randomUUID()}`, boss, Buffer.from('<svg/>'), image)).statusCode).toBe(400);
    expect((await api.put(`/v1/chats/${one.id}/messages/${randomUUID()}`, boss, { a: 1 })).statusCode).toBe(415);
  });
});

describe('файл', () => {
  const PDF = Buffer.from('%PDF-1.7 туршилт');
  const zip = (...names: string[]) => Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), Buffer.from(names.join(' '))]);
  const xlsx = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const as = (type: string, name?: string) => ({ 'content-type': type, ...(name === undefined ? {} : { 'x-file-name': encodeURIComponent(name) }) });
  const put = (body: Buffer, headers: Record<string, string>) => api.put(`/v1/chats/${one.id}/messages/${randomUUID()}`, boss, body, headers);

  it('хоёр талаас илгээж, нэртэй нь татна; зургийн замаар гарахгүй', async () => {
    const id = randomUUID();
    const sent = await api.put(`/v1/chats/${one.id}/messages/${id}`, boss, PDF, as('application/pdf', 'Падаан (5).pdf'));
    expect(sent.json()).toMatchObject({ body: null, photo: false, file: { name: 'Падаан (5).pdf', size: PDF.length } });
    expect((await chats()).find((c) => c.driver.id === one.id)?.last).toMatchObject({ photo: false, file: { name: 'Падаан (5).pdf' } });
    const got = await api.get(`/v1/my/messages/${id}/file`, one.as);
    expect(got.rawPayload.equals(PDF)).toBe(true);
    expect(got.headers).toMatchObject({
      'content-type': 'application/pdf', 'x-content-type-options': 'nosniff',
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent('Падаан ')}%285%29.pdf`,
    });
    expect((await api.get(`/v1/my/messages/${id}/photo`, one.as)).statusCode).toBe(404);
    expect((await api.get(`/v1/my/messages/${id}/file`, two.as)).statusCode).toBe(404);
    expect((await api.get(`/v1/chats/${foreign.id}/messages/${id}/file`, boss)).statusCode).toBe(404);
    const mineId = randomUUID();
    const q = `written_at=${encodeURIComponent(ago(0))}&sent_at=${encodeURIComponent(ago(0))}`;
    expect((await api.put(`/v1/my/messages/${mineId}?${q}`, one.as, zip('xl/workbook.xml'), as(xlsx, 'тооцоо.xlsx'))).statusCode).toBe(200);
    expect((await api.get(`/v1/chats/${one.id}/messages/${mineId}/file`, boss)).headers['content-type']).toBe(xlsx);
  });

  it('нэрийг цэвэрлэж, өргөтгөлийг агуулгаар; буруу файл — 400', async () => {
    const nameOf = async (name: string) => ((await put(PDF, as('application/pdf', name))).json() as MessageView).file?.name;
    expect(await nameOf('C:\\x\\..\\a\u202efdp.exe\n')).toBe('afdp.exe.pdf');
    expect(await nameOf('я'.repeat(400))).toHaveLength(184);
    expect((await put(PDF, as('application/pdf'))).statusCode).toBe(400);
    expect((await put(PDF, { 'content-type': 'application/pdf', 'x-file-name': '%E0' })).statusCode).toBe(400);
    for (const bad of [zip('a.exe'), zip('xl/workbook.xml', 'xl/vbaProject.bin'), Buffer.from('<html>')]) {
      expect((await put(bad, as(xlsx, 'a.xlsx'))).statusCode).toBe(400);
    }
    const big = Buffer.concat([JPEG, Buffer.alloc(5 * 1024 * 1024)]);
    expect((await put(big, as('application/pdf', 'a.pdf'))).statusCode).toBe(413);
  });
});

describe('захиалга хавсаргах', () => {
  it('диспетчер харагддагийг, жолооч зөвхөн өөрт оноосныг', async () => {
    const id = await order();
    expect((await tell(one.id, { order_id: id })).json()).toMatchObject({ order: { id } });
    expect((await tell(one.id, { order_id: randomUUID() })).statusCode).toBe(404);
    expect((await say(one.as, { order_id: id })).statusCode).toBe(404);
    const [unit] = (await owner.query<{ id: string }>(`SELECT id::text AS id FROM units WHERE tenant_id = $1 AND status = 'active' ORDER BY id LIMIT 1`, [t.tenant.id])).rows;
    expect((await api.post('/v1/driver-assignments', boss, { driver_id: one.id, unit_id: unit?.id })).statusCode).toBe(201);
    expect((await api.post('/v1/routes', boss, { unit_id: unit?.id, start_at: ago(0), stops: [{ orders: [{ order_id: id, action: 'dropoff' }] }] })).statusCode).toBe(201);
    expect((await say(one.as, { order_id: id })).json()).toMatchObject({ order: { id } });
    expect((await say(two.as, { order_id: id })).statusCode).toBe(404);
  });
});

describe('эрх', () => {
  it('өөр байгууллага, эрхгүй үүрэг, realm', async () => {
    const paths = [`/v1/chats/${foreign.id}/messages`, `/v1/chats/${randomUUID()}/messages`];
    for (const p of paths) {
      expect((await api.get(p, boss)).statusCode).toBe(404);
      expect((await api.post(p, boss, { id: randomUUID(), body: 'x' })).statusCode).toBe(404);
    }
    expect((await api.post(`/v1/chats/${foreign.id}/read`, boss, { seq: 1 })).statusCode).toBe(404);
    expect((await api.get('/v1/chats', user('viewer'))).statusCode).toBe(403);
    expect((await api.get(`/v1/chats/${one.id}/messages`, one.as)).statusCode).toBe(403);
    expect((await api.get('/v1/my/messages', boss)).statusCode).toBe(403);
    expect((await mine(foreign.as)).data).toEqual([]);
  });

  it('бүлгээр хязгаарлагдсан диспетчер харагдах жолоочоо л', async () => {
    const limited = user('dispatcher');
    await owner.query(`UPDATE users SET unit_access = 'groups' WHERE tenant_id = $1 AND idp_subject = $2`, [t.tenant.id, limited.idpSubject]);
    await owner.query(`DELETE FROM user_unit_groups WHERE tenant_id = $1 AND user_id = (SELECT id FROM users WHERE idp_subject = $2)`, [t.tenant.id, limited.idpSubject]);
    try {
      await say(two.as, {});
      expect(await chats(limited)).toEqual([]);
      expect(await unread(limited)).toBe(0);
      expect((await api.get(`/v1/chats/${two.id}/messages`, limited)).statusCode).toBe(404);
      expect((await tell(two.id, {}, limited)).statusCode).toBe(404);
    } finally {
      // runSeed байгаа хэрэглэгчийг өөрчилдөггүй: өөрөө буцаана, эс бөгөөс дараагийн файлууд унана.
      await owner.query(`UPDATE users SET unit_access = 'all' WHERE tenant_id = $1 AND idp_subject = $2`, [t.tenant.id, limited.idpSubject]);
    }
  });

  it('аппын эрхгүй жолоочид бичихгүй, түүх нь үлдэнэ', async () => {
    expect((await api.delete(`/v1/drivers/${two.id}/app-access`, boss)).statusCode).toBe(204);
    expect((await tell(two.id)).statusCode).toBe(409);
    const page = await chat(two.id);
    expect(page.driver?.reachable).toBe(false);
    expect(page.data.length).toBeGreaterThan(5);
  });
});

describe('бодит цагийн дохио', () => {
  it('хоёр талд, агуулгагүй; давтан илгээхэд дахин явахгүй', async () => {
    signals.length = 0;
    const id = randomUUID();
    await say(one.as, { id, body: 'нууц үг' });
    await say(one.as, { id, body: 'нууц үг' });
    const tenant = t.tenant.id.toLowerCase();
    await expect.poll(() => signals.length).toBe(1);
    expect(signals).toEqual([{ channels: [`chat:${tenant}`, `chat:${tenant}:${one.id}`], data: { type: 'chat' }, key: 'hub-key' }]);
  });

  it('токен зөвхөн өөрийн сувагт', async () => {
    const channels = (r: { json(): unknown }) => decodeJwt((r.json() as { token: string }).token)['channels'];
    const tenant = t.tenant.id.toLowerCase();
    expect(channels(await api.post('/v1/my/realtime/token', one.as))).toEqual([`chat:${tenant}:${one.id}`]);
    expect(channels(await api.post('/v1/realtime/token', boss, { purpose: 'chat' }))).toEqual([`chat:${tenant}`]);
    expect((await api.post('/v1/realtime/token', user('viewer'), { purpose: 'chat' })).statusCode).toBe(403);
    expect((await api.post('/v1/realtime/token', one.as, { purpose: 'chat' })).statusCode).toBe(403);
  });

  it('дохионы сервер унасан ч мессеж бичигдэнэ', async () => {
    hub.closeAllConnections();
    await new Promise((done) => hub.close(done));
    expect((await say(one.as, { body: 'дохиогүй' })).statusCode).toBe(200);
  });
});

it('жолоочийг устгахад яриа, зураг арилна', async () => {
  const photos = (await owner.query('SELECT 1 FROM chat_messages WHERE driver_id = $1 AND photo_id IS NOT NULL', [one.id])).rowCount;
  expect(photos).toBe(6);
  expect((await api.delete(`/v1/drivers/${one.id}`, boss)).statusCode).toBe(204);
  expect((await owner.query('SELECT 1 FROM chat_messages WHERE driver_id = $1', [one.id])).rowCount).toBe(0);
});
