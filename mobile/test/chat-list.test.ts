import { describe, expect, it, vi } from 'vitest';

const kv = vi.hoisted(() => new Map<string, unknown>());
vi.mock('@/capabilities', () => ({
  capabilities: {
    apiBase: '/m/api',
    store: {
      get: (k: string) => Promise.resolve(kv.get(k)),
      set: (k: string, v: unknown) => Promise.resolve(void kv.set(k, structuredClone(v))),
    },
  },
}));
import type { ChatMessage } from '@/api';
import { dayLabel, EMPTY, lastFromStaff, lastSeq, loadThread, mergeThread, saveThread, toLines } from '@/chat-list';

const TZ = 'Asia/Hovd';
const NOW = Date.parse('2026-12-23T08:00:00Z');
const msg = (seq: number, sender: 'driver' | 'staff', at: string, written = at): ChatMessage => ({
  seq,
  id: `m${seq}`,
  sender,
  author: sender === 'staff' ? 'Туяа' : null,
  body: 'x',
  photo: false,
  file: null,
  order: null,
  written_at: written,
  received_at: at,
});

describe('чатын хуулбар', () => {
  it('давхцсан хуудас, багассан уншсан тэмдэг эвдэхгүй', () => {
    const a = mergeThread(EMPTY, {
      messages: [msg(1, 'driver', '2026-12-23T01:00:00Z'), msg(3, 'driver', '2026-12-23T03:00:00Z')],
      read: { driver: 2, staff: 1 },
    });
    const b = mergeThread(a, {
      messages: [msg(2, 'staff', '2026-12-23T02:00:00Z'), msg(3, 'driver', '2026-12-23T03:00:00Z')],
      read: { driver: 0, staff: 3 },
    });
    expect(b.messages.map((m) => m.seq)).toEqual([1, 2, 3]);
    expect(b.read).toEqual({ driver: 2, staff: 3 });
    expect([lastSeq(b), lastFromStaff(b), lastSeq(EMPTY)]).toEqual([3, 2, 0]);
  });

  it('утсанд сүүлийн 50 үлдэж, өмнөх нь серверт байгааг санана', async () => {
    const messages = Array.from({ length: 60 }, (_, i) => msg(i + 1, 'driver', '2026-12-23T01:00:00Z'));
    await saveThread('d', { ...EMPTY, messages });
    const t = await loadThread('d');
    expect([t?.messages.length, t?.messages[0]?.seq, t?.older]).toEqual([50, 11, true]);
    kv.set('chat:d', { messages: 'эвдэрсэн' });
    expect(await loadThread('d')).toBeNull();
  });

  it('өдөр байгууллагын цагийн бүсээр; өөрийн мессеж бичсэн цагаараа', () => {
    expect(dayLabel('2026-12-22T17:30:00Z', NOW, TZ)).toBe('Өнөөдөр');
    expect(dayLabel('2026-12-22T16:30:00Z', NOW, TZ)).toBe('Өчигдөр');
    expect(dayLabel('2025-12-01T03:00:00Z', NOW, TZ)).toBe('2025 оны 12-р сарын 1');
    const lines = toLines(
      [
        msg(1, 'staff', '2026-12-22T03:00:00Z'),
        msg(2, 'staff', '2026-12-23T03:00:00Z'),
        msg(3, 'staff', '2026-12-23T03:01:00Z'),
        msg(4, 'driver', '2026-12-23T05:00:00Z', '2026-12-23T04:00:00Z'),
      ],
      NOW,
      TZ,
    );
    expect(lines.map((l) => [l.day, l.first, l.time])).toEqual([
      ['Өчигдөр', true, '10:00'],
      ['Өнөөдөр', true, '10:00'],
      [null, false, '10:01'],
      [null, true, '11:00'],
    ]);
  });
});
