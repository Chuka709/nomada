import { describe, expect, it, vi } from 'vitest';
import { listChats, listMessages, type Message, sendMessage } from '@/chat/chat-api';
import { changeOutbox, dropFromOutbox, outboxOf, patchOutbox, type Sending } from '@/chat/outbox';
import { dayLabel, isLate, mergeMessages, mergeRead, shortWhen, toBlocks } from '@/chat/chat-list';

const TZ = 'Asia/Hovd';
const NOW = Date.parse('2026-12-23T08:00:00Z'); // Ховдод 15:00
const at = (minutesAgo: number): string => new Date(NOW - minutesAgo * 60_000).toISOString();
const msg = (seq: number, sender: 'driver' | 'staff', minutesAgo: number, rest: Partial<Message> = {}): Message => ({
  seq,
  id: `m${String(seq)}`,
  sender,
  author: sender === 'staff' ? 'Туяа' : null,
  body: 'x',
  photo: false,
  order: null,
  written_at: at(minutesAgo),
  received_at: at(minutesAgo),
  ...rest,
});

describe('жагсаалт', () => {
  it('давхцсан хариуг seq-ээр нэгтгэнэ', () => {
    const merged = mergeMessages([msg(1, 'driver', 9), msg(3, 'staff', 7)], [msg(2, 'driver', 8), msg(3, 'staff', 7)]);
    expect(merged.map((m) => m.seq)).toEqual([1, 2, 3]);
    expect(mergeRead({ driver: 3, staff: 1 }, { driver: 2, staff: 4 })).toEqual({ driver: 3, staff: 4 });
  });

  it('өдөр, хүн, завсарлагаар бүлэглэж, уншаагүйг тэмдэглэнэ', () => {
    const blocks = toBlocks(
      [
        msg(1, 'driver', 24 * 60),
        msg(2, 'driver', 30),
        msg(3, 'driver', 29),
        msg(4, 'driver', 10),
        msg(5, 'staff', 9),
        msg(6, 'staff', 9, { author: 'Болд' }),
      ],
      3,
      NOW,
      TZ,
    );
    expect(blocks.map((b) => b.messages.map((m) => m.seq))).toEqual([[1], [2, 3], [4], [5], [6]]);
    expect(blocks.map((b) => b.day)).toEqual(['Өчигдөр', 'Өнөөдөр', null, null, null]);
    expect(blocks.map((b) => b.fresh)).toEqual([false, false, true, false, false]);
  });

  it('хоцорч ирсэн мессеж, огнооны бичвэр', () => {
    expect(isLate(msg(1, 'driver', 0, { written_at: at(120) }))).toBe(true);
    expect(isLate(msg(1, 'driver', 0, { written_at: at(1) }))).toBe(false);
    expect(shortWhen(at(60), NOW, TZ)).toBe('14:00');
    expect(dayLabel('2026-12-01T02:00:00Z', NOW, TZ)).toBe('12-р сарын 1');
    expect(dayLabel('2025-12-01T02:00:00Z', NOW, TZ)).toBe('2025 оны 12-р сарын 1');
  });
});

describe('API', () => {
  const reply = (body: unknown) => vi.fn<typeof fetch>(() => Promise.resolve(Response.json(body)));

  it('шүүлт, хуудас', async () => {
    const f = reply({ data: [], next_cursor: null, timezone: TZ });
    await listChats({ unread: true, q: ' Дорж ', after: 'c' }, f);
    const url = new URL(f.mock.calls[0]?.[0] as string, 'http://x');
    expect(Object.fromEntries(url.searchParams)).toEqual({ limit: '50', unread: 'true', q: 'Дорж', after: 'c' });
    const g = reply({});
    await expect(listMessages('d', { after: 0 }, g)).rejects.toThrow('Хариуны хэлбэр');
    expect(g.mock.calls[0]?.[0]).toBe('/api/v1/chats/d/messages?limit=100&after=0');
  });

  it('бичвэр POST, зураг PUT; id-г давтан ашиглана', async () => {
    const f = reply(msg(1, 'staff', 0));
    await sendMessage('d', { id: 'i', body: 'За', photo: null, order: { id: 'o', number: 5 } }, f);
    expect(f.mock.calls[0]?.[0]).toBe('/api/v1/chats/d/messages');
    expect(JSON.parse(f.mock.calls[0]?.[1]?.body as string)).toEqual({ id: 'i', body: 'За', order_id: 'o' });
    const photo = new Blob(['x'], { type: 'image/jpeg' });
    await sendMessage('d', { id: 'i', body: null, photo, order: null }, f);
    expect(f.mock.calls[1]?.[0]).toBe('/api/v1/chats/d/messages/i');
    expect(f.mock.calls[1]?.[1]).toMatchObject({
      method: 'PUT',
      headers: { 'content-type': 'image/jpeg' },
      body: photo,
    });
  });
});

it('илгээж буй мессеж яриа бүрд тусдаа, бүтээгүй нь үлдэнэ', () => {
  const m: Sending = { id: 'a', body: 'x', photo: null, order: null, uri: null, error: null };
  changeOutbox('d', (s) => [...s, m, { ...m, id: 'b' }]);
  patchOutbox('d', 'a', 'Сүлжээ');
  expect(outboxOf('d').map((x) => x.error)).toEqual(['Сүлжээ', null]);
  expect(outboxOf('e')).toEqual([]);
  dropFromOutbox('d', m);
  expect(outboxOf('d').map((x) => x.id)).toEqual(['b']);
});
