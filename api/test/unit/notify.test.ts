// Анхааруулгын хүргэлт (ADR-0019 §7): дотоод хаягийн хориг, түлхүүр, агуулга, Telegram, дахин оролдох давталт.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { METRIC } from '../../src/common/measures';
import type { Language } from '../../src/i18n/t';
import { compose, composePush, composeReport, html, plain, webhookBody } from '../../src/notify/messages';
import { guardedLookup, isPublicIp, webhookUrlProblem } from '../../src/notify/net-guard';
import { loadNotifyEnv } from '../../src/notify/notify-env';
import { open, seal } from '../../src/notify/secret-box';
import { codeHash, handleUpdate, telegramSender } from '../../src/notify/telegram';
import type { Item, Message, Outcome } from '../../src/notify/types';
import { sign } from '../../src/notify/webhook-sender';
import { ChannelWorker } from '../../src/notify/worker';
import { Histogram } from '../../src/common/metrics';

const WEB = 'https://app.nomada.test';
const item = (x: Partial<Item> = {}): Item => ({
  delivery_id: 'd1',
  created_at: new Date('2026-12-22T06:05:01.234Z'),
  sequence: 1_797_919_501_234_567,
  alert_id: 'a1',
  rule_id: 'r1',
  rule_name: 'Хурд <80>',
  severity: 'critical',
  unit_id: 'u1',
  unit_name: 'Приус',
  plate_number: '1234УБА',
  started_at: new Date('2026-12-22T06:04:00Z'),
  fired_at: new Date('2026-12-22T06:05:00Z'),
  ended_at: new Date('2026-12-22T06:09:00Z'),
  max_speed_kmh: 96.04,
  late: false,
  latitude: 47.912345,
  longitude: 106.912345,
  ...x,
});
const message = (x: Partial<Message> = {}): Message => ({
  message_id: 'm1',
  measures: METRIC,
  tenant_id: 't1',
  language: 'mn',
  event: 'triggered',
  urgent: false,
  total: 1,
  target: { timezone: 'Asia/Ulaanbaatar', chat_id: '7' },
  items: [item()],
  ...x,
});

describe('хөтчийн мэдэгдэл', () => {
  it('нэг анхааруулга: дүрэм, машин, мэдрэгч эсвэл өөрийн текст; байршилгүй', () => {
    expect(composePush(message())).toEqual({
      title: 'Хурд <80> — Приус (1234УБА)', body: 'Ноцтой · 14:05', tag: 'a1', path: '/alerts?id=a1', severity: 'critical', test: false, lang: 'mn',
    });
    const own = composePush(message({ items: [item({ message: 'Хурдаа сааруул' })] }));
    expect(own).toMatchObject({ title: 'Хурд <80>', body: 'Хурдаа сааруул\nПриус (1234УБА) · Ноцтой · 14:05' });
    expect(JSON.stringify(own)).not.toContain('47.9');
  });
  it('олон: тоо, эхний 3, хамгийн өндөр түвшин', () => {
    const items = [item({ alert_id: 'x', severity: 'info' }), item({ severity: 'warning' }), item({ severity: 'info' }), item({ severity: 'info' })];
    const p = composePush(message({ total: 12, items }));
    expect(p).toMatchObject({ title: '12 шинэ анхааруулга', tag: 'x', path: '/alerts', severity: 'warning' });
    expect(p.body.split('\n')).toHaveLength(4);
    expect(p.body).toContain('ба өөр 9');
  });
  it('хамгийн урт нь ч push-ийн 4096 байтад багтана', () => {
    const long = '₮'.repeat(3_000);
    const big = item({ rule_name: long, unit_name: long, plate_number: long, message: long });
    for (const m of [message({ items: [big] }), message({ total: 9, items: [big, big, big, big] })]) {
      expect(Buffer.byteLength(JSON.stringify(composePush(m)))).toBeLessThan(3_900);
    }
  });
  it('туршилт', () => {
    expect(composePush(message({ event: 'test', items: [] }))).toMatchObject({ tag: 'test', test: true });
  });
});

describe('дотоод сүлжээний хориг', () => {
  it.each([
    '10.1.2.3', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '0.0.0.0',
    '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fc00::1', 'fd12::1', '::ffff:10.0.0.1', '::ffff:8.8.8.8',
    '64:ff9b::a00:1', '2002:a00:1::', '2001::1', '2001:db8::1', 'ff02::1', 'x',
  ])('%s хаалттай', (ip) => {
    expect(isPublicIp(ip)).toBe(false);
  });
  it.each(['8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700::1111'])('%s нээлттэй', (ip) => {
    expect(isPublicIp(ip)).toBe(true);
  });

  it('хаяг', () => {
    const problem = (u: string, allowLocal = false): string | null => webhookUrlProblem(u, { allowLocal });
    expect(problem('https://erp.example.mn/hook?x=1')).toBeNull();
    expect(problem('https://8.8.8.8/')).toBeNull();
    for (const bad of [
      'http://erp.example.mn/', 'ftp://erp.example.mn/', 'erp', 'https://u:p@erp.example.mn/', 'https://localhost/',
      'https://intranet/', 'https://db.internal/', 'https://10.0.0.1/', 'https://2130706433/', 'https://0x7f.1/',
      'https://[::1]/', 'https://[::ffff:127.0.0.1]/', 'http://localhost/',
    ]) {
      expect(problem(bad), bad).not.toBeNull();
    }
    expect(problem('http://localhost:9000/x', true)).toBeNull();
    expect(problem('http://127.0.0.1:9000/x', true)).toBeNull();
    expect(problem('http://10.0.0.1/', true)).not.toBeNull();
    expect(problem('http://erp.example.mn/', true)).not.toBeNull();
  });

  it('нэр нь нэг ч дотоод хаяг руу заавал холбогдохгүй', async () => {
    const look = (addresses: string[], allowLocal = false): Promise<unknown> =>
      new Promise((resolve) => {
        guardedLookup({ allowLocal }, (_, cb) => {
          cb(null, addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));
        })('x.example', { all: false }, (err, address) => {
          resolve(err?.code ?? address);
        });
      });
    expect(await look(['8.8.8.8'])).toBe('8.8.8.8');
    expect(await look(['8.8.8.8', '10.0.0.1'])).toBe('EFORBIDDENADDRESS');
    expect(await look(['127.0.0.1'])).toBe('EFORBIDDENADDRESS');
    expect(await look(['127.0.0.1'], true)).toBe('127.0.0.1');
    expect(await look(['169.254.169.254'], true)).toBe('EFORBIDDENADDRESS');
  });
});

it('түлхүүр: зөвхөн өөрийн мөрд нээгдэнэ, өөрчилбөл танина', () => {
  const key = Buffer.alloc(32, 7);
  const box = seal(key, 'whsec_x', 'webhook:t:1');
  expect(box.includes('whsec_x')).toBe(false);
  expect(open(key, box, 'webhook:t:1')).toBe('whsec_x');
  expect(() => open(key, box, 'webhook:t:2')).toThrow();
  expect(() => open(Buffer.alloc(32, 8), box, 'webhook:t:1')).toThrow();
  const bad = Buffer.from(box);
  bad[bad.length - 1] = (bad.at(-1) ?? 0) ^ 1;
  expect(() => open(key, bad, 'webhook:t:1')).toThrow();
});

describe('агуулга', () => {
  it('ганц анхааруулга: байгууллагын цагаар, координатгүй, HTML escape', () => {
    const t = compose(message(), WEB);
    expect(t.subject).toBe('Ноцтой: Хурд <80> — Приус');
    expect(plain(t)).toContain('Машин: Приус (1234УБА)');
    expect(plain(t)).toContain('Цаг: 2026-12-22 14:05');
    expect(plain(t)).toContain('Дээд хурд: 96 км/ц');
    expect(plain(t)).toContain(`${WEB}/alerts?id=a1`);
    const page = html(t, { label: 'Тохиргоо', url: `${WEB}/x` });
    expect(page).toContain('Хурд &#60;80&#62;');
    for (const text of [plain(t), page]) expect(text).not.toMatch(/47\.9|106\.9/);
  });
  it('мэдрэгчийн утга, хязгаар', () => {
    const volt = { name: 'Тэжээл', kind: 'voltage', unit: 'В', op: 'below' as const, limit: 22, value: 21.4 };
    const lines = (...sensors: (typeof volt)[]): string[] => compose(message({ items: [item({ sensors })] }), WEB).lines;
    expect(lines(volt)).toContain('Тэжээл: 21.4 В (хязгаар 22 В)');
    expect(lines({ ...volt, value: 21.9961 })).toContain('Тэжээл: 21.996 В (хязгаар 22 В)');
    expect(lines({ ...volt, unit: '', limit: -5, value: -7.123 })).toContain('Тэжээл: −7.12 (хязгаар −5)');
    expect(lines({ ...volt, name: 'Хаалга', kind: 'digital', limit: 0.5, value: 1 })).toContain('Хаалга: тийм');
    const many = compose(message({ total: 2, items: [item({ sensors: [volt] }), item()] }), WEB);
    expect(many.lines[0]).toMatch(/\(Ноцтой\) · Тэжээл: 21\.4 В$/);
    const body = JSON.parse(webhookBody(message({ items: [item({ sensors: [volt] })] }))) as { alert: unknown };
    expect(body.alert).toMatchObject({ sensors: [volt] });
    expect(JSON.parse(webhookBody(message()))).toMatchObject({ alert: { sensors: [] } });
  });
  it('дүрмийн өөрийн текст: гарчиг, нэгтгэл, webhook', () => {
    const own = item({ message: 'Приус Гараж орчимд <96> км/ц' });
    const t = compose(message({ items: [own] }), WEB);
    expect(t.subject).toBe('Ноцтой: Приус Гараж орчимд <96> км/ц');
    expect(t.title).toBe('Приус Гараж орчимд <96> км/ц');
    expect(t.lines.slice(0, 2)).toEqual(['Дүрэм: Хурд <80>', 'Машин: Приус (1234УБА)']);
    expect(compose(message({ items: [item({ message: 'х'.repeat(900) })] }), WEB).subject.length).toBeLessThan(165);
    const many = compose(message({ total: 2, items: [own, item()] }), WEB);
    expect(many.lines[0]).toMatch(/· Приус Гараж орчимд <96> км\/ц \(Ноцтой\)$/);
    const long = Array.from({ length: 10 }, () => item({ message: 'х'.repeat(1000) }));
    expect(plain(compose(message({ total: 99, items: long }), WEB)).length).toBeLessThan(4096);
    expect(JSON.parse(webhookBody(message({ items: [own] })))).toMatchObject({ alert: { message: own.message, rule_name: 'Хурд <80>' } });
    expect(JSON.parse(webhookBody(message()))).toMatchObject({ alert: { message: null } });
  });
  it('хуваарьт тайлан: гарсан, гараагүй', () => {
    const r = {
      message_id: 'r1', id: 'r1', tenant_id: 't', language: 'mn' as const, attempt: 1, email: 'a@x.mn', name: 'А', schedule_name: 'Өглөөний <гүйлт>',
      scope_label: 'Бүх машин', from_date: '2026-12-22', to_date: '2026-12-22', units: 5, done: true,
    };
    const ok = composeReport(r, WEB);
    expect(ok.subject).toBe('Тайлан: Өглөөний <гүйлт>, 2026-12-22');
    expect(plain(ok)).toContain('Машин: Бүх машин (нийт 5)');
    expect(ok.link.url).toBe(`${WEB}/reports?id=r1`);
    expect(html(ok, { label: 'x', url: WEB })).toContain('Өглөөний &#60;гүйлт&#62;');
    const bad = composeReport({ ...r, done: false, from_date: '2026-12-15', scope_label: '2885', units: 1 }, WEB);
    expect(bad.subject).toBe('Тайлан гарсангүй: Өглөөний <гүйлт>, 2026-12-15 – 2026-12-22');
    expect(plain(bad)).toContain('Машин: 2885\n');
  });
  it('хүлээн авагчийн хэлээр: гарчиг, мөр, холбоос; дүрэм, машины нэр хэвээр', () => {
    const volt = { name: 'Volt', kind: 'voltage', unit: 'V', op: 'below' as const, limit: 11, value: 10.5 };
    const en = message({ language: 'en', items: [item({ rule_name: 'Speed', unit_name: 'Truck', plate_number: null, sensors: [volt, { ...volt, kind: 'digital', value: 1 }] })] });
    const t = compose(en, WEB);
    expect([t.subject, ...t.lines]).toEqual([
      'Critical: Speed — Truck', 'Vehicle: Truck', 'Severity: Critical', 'Time: 2026-12-22 14:05', 'Volt: 10.5 V (limit 11 V)', 'Volt: yes', 'Top speed: 96 km/h',
    ]);
    expect(html(t, { label: 'x', url: WEB }, 'en')).toContain('<html lang="en">');
    expect(composePush(en)).toMatchObject({ lang: 'en', body: 'Volt: 10.5 V · Volt: yes\nCritical · 14:05' });
    const ru = message({ language: 'ru', total: 21, items: Array.from({ length: 10 }, () => item()) });
    expect([compose(ru, WEB).subject, compose(ru, WEB).lines[10], composePush(ru).title]).toEqual(['21 новое оповещение', 'и ещё 11', '21 новое оповещение']);
  });
  it('хүлээн авагчийн нэгжээр: хурд, литрээр хэмждэг мэдрэгч; өөр нэгж хэвээр', () => {
    const fuel = { name: 'Түлш', kind: 'fuel_level', unit: 'л', op: 'below' as const, limit: 40, value: 37.9 };
    const m = message({ measures: { distance: 'mi', volume: 'gal' }, items: [item({ sensors: [fuel, { ...fuel, name: 'Тэжээл', unit: 'В' }] })] });
    expect(compose(m, WEB).lines.slice(-3)).toEqual(['Түлш: 10.01 галлон (хязгаар 10.57 галлон)', 'Тэжээл: 37.9 В (хязгаар 40 В)', 'Дээд хурд: 60 миль/ц']);
    expect(composePush(m).body).toContain('Түлш: 10.01 галлон');
    expect(JSON.parse(webhookBody(m))).toMatchObject({ alert: { sensors: [{ unit: 'л', value: 37.9 }, { unit: 'В' }] } });
  });
  it('нэгтгэсэн, зогссон webhook, туршилт', () => {
    const many = compose(message({ total: 12, items: Array.from({ length: 10 }, () => item()) }), WEB);
    expect(many.subject).toBe('12 шинэ анхааруулга');
    expect(many.lines).toHaveLength(11);
    expect(many.lines[10]).toBe('ба өөр 2');
    const off = message({ event: 'webhook_disabled', target: { timezone: 'UTC', webhook_name: 'ERP' }, items: [item({ alert_id: null })] });
    expect(compose(off, WEB).subject).toBe('«ERP» webhook зогслоо');
    expect(compose(message({ event: 'test' }), WEB).link.url).toBe(`${WEB}/settings/notifications`);
  });
  it('webhook: байршил зөвхөн зөвшөөрсөн үед; эхэлсэн мэдээг хожуу илгээсэн ч дууссан гэж хэлэхгүй', () => {
    const body = (m: Message): Record<string, unknown> => JSON.parse(webhookBody(m)) as Record<string, unknown>;
    const a = body(message());
    expect(a).toMatchObject({
      event_id: 'd1',
      type: 'alert.triggered',
      occurred_at: '2026-12-22T06:05:00.000Z',
      sequence: 1_797_919_501_234_567,
      alert: { id: 'a1', ended_at: null, max_speed_kmh: 96 },
      unit: { id: 'u1', plate_number: '1234УБА' },
    });
    expect(JSON.stringify(a)).not.toContain('location');
    const b = body(message({ event: 'resolved', target: { timezone: 'UTC', include_location: true } }));
    expect(b).toMatchObject({
      type: 'alert.resolved',
      occurred_at: '2026-12-22T06:09:00.000Z',
      alert: { ended_at: '2026-12-22T06:09:00.000Z', location: { lat: 47.912345, lon: 106.912345 } },
    });
    expect(body(message({ event: 'test', items: [item({ alert_id: null, fired_at: null })] }))).toEqual({
      event_id: 'd1',
      type: 'webhook.test',
      occurred_at: '2026-12-22T06:05:01.234Z',
      sequence: 1_797_919_501_234_567,
    });
  });
  it('webhook: захиалгын мэдээ хуулбараас, анхааруулгын талбаргүй', () => {
    const payload = { occurred_at: new Date('2026-12-22T06:00:00Z'), late: true, order: { id: 'o1', status: 'delivered' }, unit: null };
    const m = message({ event: 'order_delivered', items: [item({ alert_id: null, payload })] });
    expect(JSON.parse(webhookBody(m))).toEqual({
      event_id: 'd1',
      type: 'order.delivered',
      occurred_at: '2026-12-22T06:00:00.000Z',
      sequence: 1_797_919_501_234_567,
      late: true,
      order: { id: 'o1', status: 'delivered' },
      unit: null,
    });
  });
  it('гарын үсэг (docs/16-ийн жишээ хүлээн авагч ингэж шалгана)', () => {
    expect(sign('key', 1, '{}')).toMatch(/^t=1,v1=[0-9a-f]{64}$/);
    expect(sign('key', 1, '{}')).not.toBe(sign('key', 2, '{}'));
  });
});

describe('Telegram', () => {
  const update = (text: string, type = 'private') => ({
    update_id: 1,
    message: { text, chat: { id: 7, type, first_name: 'Бат' } },
  });
  it('зөвхөн хувийн чатыг, зөв хэлбэрийн кодоор холбоно', async () => {
    const code = 'A'.repeat(32);
    const link = vi.fn((hash: Buffer) => Promise.resolve(hash.equals(codeHash(code)) ? 'Хүр' : null));
    const unlink = vi.fn(() => Promise.resolve(1));
    const said: string[] = [];
    let lang: Language = 'mn';
    const go = (text: string, type?: string): Promise<void> =>
      handleUpdate(update(text, type), { link, unlink, language: () => Promise.resolve(lang) }, (_, t) => {
        said.push(t);
        return Promise.resolve();
      });
    await go(`/start ${code}`, 'group');
    await go('сайн уу');
    expect(said).toEqual([]);
    await go(`/start ${code}`);
    expect(link).toHaveBeenCalledWith(codeHash(code), '7', 'Бат');
    expect(said.pop()).toContain('«Хүр»');
    await go(`/start ${'B'.repeat(32)}`);
    expect(said.pop()).toContain('хүчингүй');
    await go('/start');
    expect(link).toHaveBeenCalledTimes(2);
    await go('/stop');
    expect(unlink).toHaveBeenCalledWith('7');
    lang = 'en';
    await go('/stop');
    expect(said.pop()).toContain('Notifications are off');
  });

  it('хариуг ангилна, токен алдаанд гарахгүй', async () => {
    let reply: [number, unknown] = [200, { ok: true, result: {} }];
    const server = createServer((req, res) => {
      req.resume();
      res.writeHead(reply[0], { 'content-type': 'application/json' }).end(JSON.stringify(reply[1]));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const apiUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    const send = telegramSender({ token: '1:secret', apiUrl, webUrl: WEB, timeoutMs: 1000 });
    const get = (status: number, body: unknown): Promise<Outcome> => {
      reply = [status, body];
      return send(message());
    };
    expect(await get(200, { ok: true, result: {} })).toEqual({ ok: true, code: 200 });
    expect(await get(403, { ok: false, description: 'Forbidden: bot was blocked' })).toMatchObject({ error: 'telegram_blocked', permanent: true });
    expect(await get(400, { ok: false, description: 'Bad Request: chat not found' })).toMatchObject({ error: 'telegram_blocked' });
    expect(await get(429, { ok: false, parameters: { retry_after: 17 } })).toMatchObject({ retryAfterS: 17 });
    expect(await get(401, { ok: false, description: 'Unauthorized' })).toMatchObject({ service: true, code: 401 });
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    const down = await get(200, {});
    expect(down).toMatchObject({ error: 'telegram_service', service: true });
    expect(JSON.stringify(down)).not.toContain('secret');
  });
});

describe('давталт', () => {
  const run = async (send: () => Promise<Outcome>, until: (w: ChannelWorker<Message>) => boolean, count = 100) => {
    let left = count;
    const limits: number[] = [];
    const finish = vi.fn((_m: Message, r: Outcome) => Promise.resolve(r.ok ? 'sent' : 'retry'));
    const w = new ChannelWorker(
      {
        claim: (limit) => {
          limits.push(limit);
          const n = Math.min(limit, left);
          left -= n;
          return Promise.resolve(Array.from({ length: n }, () => message()));
        },
        finish,
      },
      { channel: 'email', send, concurrency: 4, pollMs: 5, log: () => undefined },
    );
    const done = w.run();
    await vi.waitFor(() => { expect(until(w)).toBe(true); }, { timeout: 3000, interval: 5 });
    w.stop();
    await done;
    return { w, finish, limits };
  };
  it('зэрэгцээ хязгаараас хэтрэхгүй, бүгдийг дуусгана', async () => {
    let now = 0;
    let peak = 0;
    const { w, finish } = await run(async () => {
      now += 1;
      peak = Math.max(peak, now);
      await new Promise((r) => setTimeout(r, 2));
      now -= 1;
      return { ok: true, code: 250 };
    }, (x) => x.counts.sent === 20, 20);
    expect(peak).toBe(4);
    expect(finish).toHaveBeenCalledTimes(20);
    expect(w.paused).toBe(false);
  });
  it('хүргэсэн хугацааг зөвхөн амжилттайд тоолно', async () => {
    const histogram = new Histogram('d', 'channel', [5]);
    for (const outcome of ['sent', 'retry']) {
      let left = 1;
      const w = new ChannelWorker<Message>(
        { claim: () => Promise.resolve(left-- > 0 ? [message()] : []), finish: () => Promise.resolve(outcome) },
        {
          channel: outcome, send: () => Promise.resolve({ ok: true, code: 1 }), concurrency: 1, pollMs: 5, log: () => undefined,
          delivery: { histogram, since: () => new Date(Date.now() - 6_000) },
        },
      );
      const done = w.run();
      await vi.waitFor(() => { expect(w.counts.sent + w.counts.retry).toBe(1); });
      w.stop();
      await done;
    }
    const text = histogram.lines().join('\n');
    expect(text).toContain('d_bucket{channel="sent",le="5.0"} 0');
    expect(text).toContain('d_count{channel="sent"} 1');
    expect(text).toContain('d_count{channel="retry"} 0');
  });
  it('үйлчилгээ унавал завсарлана: оролдлого барахгүй', async () => {
    const { finish } = await run(() => Promise.resolve({ ok: false, error: 'email_service', code: null, service: true }), (w) => w.paused);
    expect(finish.mock.calls.length).toBeLessThanOrEqual(8);
  });
  it('хүлээн авагчийн алдаа завсарлуулахгүй; илгээгч унасан ч үр дүн бичигдэнэ', async () => {
    const { w } = await run(() => Promise.reject(new Error('x')), (x) => x.counts.retry === 30, 30);
    expect(w.paused).toBe(false);
  });
});

it('тохиргоо: түлхүүрийн уртыг шалгана, утгыг хэвлэхгүй', () => {
  const base = { NOTIFY_DATABASE_URL: 'postgresql://u:p@h/db', WEB_URL: `${WEB}/` };
  expect(loadNotifyEnv({ ...base, SMTP_HOST: '' })).toMatchObject({ WEB_URL: WEB, SMTP_HOST: undefined, WEBHOOK_ALLOW_LOCAL: false });
  expect(() => loadNotifyEnv({ ...base, WEBHOOK_SECRET_KEY: 'c2hvcnQ=' })).toThrow(/WEBHOOK_SECRET_KEY/);
  try {
    loadNotifyEnv({ ...base, TELEGRAM_BOT_TOKEN: 'буруу-токен' });
    expect.unreachable();
  } catch (err) {
    expect(String(err)).toContain('TELEGRAM_BOT_TOKEN');
    expect(String(err)).not.toContain('буруу-токен');
  }
});
