// Өглөөний товч мэдээ (ADR-0050): агуулга, суваг сонголт, дараалалд нэмэх.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { queueBriefs } from '../../src/reports/morning-briefs';
import { composeBrief } from '../../src/notify/messages';
import { briefSender } from '../../src/notify/telegram';
import { MorningBrief, type Outcome } from '../../src/notify/types';

const brief = (content: object, chat_id: string | null = null): MorningBrief =>
  MorningBrief.parse({ tenant_id: 't', language: 'mn', user_id: 'u', day: '2027-01-10', attempt: 1, email: 'a@b.test', name: 'Бат', chat_id, content });
const lines = (content: object): string[] => composeBrief(brief(content), 'https://w').lines.slice(0, -1);

describe('агуулга', () => {
  it('таван мөр, хариуцагч, машины нэр; гарчигт тоо', () => {
    const t = composeBrief(
      brief({
        alerts: { total: 9, critical: 2, unassigned: 1, owners: [{ name: 'Бат', n: 4 }, { name: 'Сараа', n: 3 }, { name: 'Дорж', n: 1 }] },
        orders: { total: 2, machines: 1, units: ['A'] },
        silent: { total: 5, machines: 5, units: ['A', 'B', 'C'] },
        licences: { total: 1, machines: 1, units: ['A'] },
        documents: { total: 4, machines: 2, units: ['A', 'B'] },
      }),
      'https://w',
    );
    expect(t.subject).toBe('Өглөөний мэдээ: анхаарах 5 зүйл');
    expect(t.lines.slice(0, 5)).toEqual([
      'Анхааруулга: 9 шийдээгүй, ноцтой 2. Хариуцагч: Бат 4, Сараа 3, бусад 1, хариуцагчгүй 1',
      'Захиалга: 2 хоцорсон. Машинууд: A',
      'Нэг хоног мэдээлэл ирээгүй: 5 машин. Машинууд: A, B, C ба өөр 2',
      'Жолоочийн үнэмлэх: 1 хугацаа дууссан. Машинууд: A',
      'Машины баримт: 4 хугацаа дууссан. Машинууд: A, B',
    ]);
    expect(t.link.url).toBe('https://w/today');
  });
  it('шалгаж чадаагүйг анхаарах зүйлд тоолохгүй', () => {
    const subject = (c: object) => composeBrief(brief(c), 'https://w').subject;
    expect(subject({ silent: { unknown: true } })).toBe('Өглөөний мэдээ: машинуудыг шалгаж чадсангүй');
    expect(subject({ silent: { unknown: true }, orders: { total: 1, machines: 0, units: [] } })).toBe('Өглөөний мэдээ: анхаарах 1 зүйл');
  });
  it('хариуцагчгүй, машингүй захиалга, шалгаж чадаагүй', () => {
    expect(lines({ alerts: { total: 1, critical: 0, unassigned: 1, owners: [] }, orders: { total: 1, machines: 0, units: [] }, silent: { unknown: true } })).toEqual([
      'Анхааруулга: 1 шийдээгүй. Хариуцагч томилоогүй', 'Захиалга: 1 хоцорсон', 'Машинууд холбоотой эсэхийг шалгаж чадсангүй',
    ]);
  });
});

describe('суваг', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const bot = { token: '1:x', apiUrl: 'https://tg.test', webUrl: 'https://w', timeoutMs: 1000 };
  const OK: Outcome = { ok: true, code: 250 };
  const content = { silent: { unknown: true } };
  const reply = (status: number, body: object) => vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status }))));
  it('Telegram асаасан бол зөвхөн түүгээр', async () => {
    reply(200, { ok: true });
    const mail = vi.fn(() => Promise.resolve(OK));
    expect((await briefSender(mail, bot)(brief(content, '7'))).ok).toBe(true);
    expect(mail).not.toHaveBeenCalled();
  });
  it('бот хаагдсан бол и-мэйлээр; түр алдаанд дахин оролдоно', async () => {
    const mail = vi.fn(() => Promise.resolve(OK));
    reply(403, { ok: false, description: 'blocked' });
    expect(await briefSender(mail, bot)(brief(content, '7'))).toEqual(OK);
    expect(mail).toHaveBeenCalledOnce();
    reply(502, { ok: false });
    expect(await briefSender(mail, bot)(brief(content, '7'))).toMatchObject({ ok: false, service: true });
    expect(mail).toHaveBeenCalledOnce();
  });
  it('холбоогүй эсвэл ботгүй бол и-мэйлээр; аль нь ч үгүй бол эцсийн алдаа', async () => {
    const mail = vi.fn(() => Promise.resolve(OK));
    await briefSender(mail, bot)(brief(content));
    await briefSender(mail, null)(brief(content, '7'));
    expect(mail).toHaveBeenCalledTimes(2);
    expect(await briefSender(null, bot)(brief(content))).toMatchObject({ ok: false, permanent: true });
  });
});

it('ClickHouse хариугүй, нэг байгууллагын алдаа: бусад нь үргэлжилнэ', async () => {
  const got: [string, string[] | null][] = [];
  const log = vi.fn();
  const U = '5d000000-0000-7000-8000-000000000101';
  const n = await queueBriefs(
    {
      briefTenants: () => Promise.resolve(['a', 'b', 'c']),
      queueBriefs: (t, heard) => (t === 'b' ? Promise.reject(new Error('db')) : (got.push([t, heard]), Promise.resolve(1))),
    },
    { query: ((_: string, p: { tenant: string }) => (p.tenant === 'a' ? Promise.reject(new Error('ch')) : Promise.resolve([{ unit_id: U }]))) as never },
    { log, describe: String },
  );
  expect(got).toEqual([['a', null], ['c', [U]]]);
  expect([n, log.mock.calls.length]).toEqual([2, 2]);
});
