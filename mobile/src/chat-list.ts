// Чатын хадгалсан хуулбар ба жагсаалтын цэвэр хэсэг.
import { z } from 'zod';
import { type ChatMessage, ChatMessages, ChatRead } from './api';
import { capabilities } from './capabilities';
import { clock, dayMonth, dayOffset, isoDate } from './dates';
import { t as tr } from '@/i18n/t';

/** Чаттай холбоотой бүх түлхүүрийн угтвар: гарах, эрх хаагдахад хамт арилна. */
export const CHAT_KEYS = 'chat';
const cacheKey = (driver: string): string => `chat:${driver}`;
export const chatDraftKey = (driver: string): string => `chat-draft:${driver}`;
/** Утсанд хадгалах сүүлийн мессеж. */
const KEEP = 50;

const Thread = z.object({ messages: ChatMessages, older: z.boolean(), read: ChatRead });
export type Thread = z.infer<typeof Thread>;
export const EMPTY: Thread = { messages: [], older: false, read: { driver: 0, staff: 0 } };

export async function loadThread(driver: string): Promise<Thread | null> {
  const saved = Thread.safeParse(await capabilities.store.get(cacheKey(driver)));
  return saved.success ? saved.data : null;
}
export const saveThread = (driver: string, t: Thread): Promise<void> =>
  capabilities.store.set(cacheKey(driver), {
    ...t,
    messages: t.messages.slice(-KEEP),
    older: t.older || t.messages.length > KEEP,
  });

/** `seq`-ээр нэг удаа, өсөхөөр; уншсан тэмдэг буцаж багасахгүй. */
export function mergeThread(t: Thread, page: { messages: readonly ChatMessage[]; read?: ChatRead }): Thread {
  const all = new Map(t.messages.map((m) => [m.seq, m]));
  for (const m of page.messages) all.set(m.seq, m);
  return {
    ...t,
    messages: [...all.values()].sort((a, b) => a.seq - b.seq),
    read: {
      driver: Math.max(t.read.driver, page.read?.driver ?? 0),
      staff: Math.max(t.read.staff, page.read?.staff ?? 0),
    },
  };
}
export const lastSeq = (t: Thread): number => t.messages.at(-1)?.seq ?? 0;
export const lastFromStaff = (t: Thread): number => t.messages.findLast((m) => m.sender === 'staff')?.seq ?? 0;

export function dayLabel(iso: string, now: number, timezone: string): string {
  const date = isoDate(Date.parse(iso), timezone);
  const offset = dayOffset(date, now, timezone);
  if (offset >= 0) return tr('Өнөөдөр');
  if (offset === -1) return tr('Өчигдөр');
  const y = date.slice(0, 4);
  const short = dayMonth(date);
  return isoDate(now, timezone).startsWith(y) ? short : tr('{0} оны {1}', y, short);
}
/** Өөрийнхөө мессежийг бичсэн цагаар нь, ирснийг ирсэн цагаар нь. */
const timeOf = (m: ChatMessage): string => (m.sender === 'driver' ? m.written_at : m.received_at);
export interface Line {
  message: ChatMessage;
  day: string | null;
  /** Нэг хүний дараалсан мессежийн эхнийх. */
  first: boolean;
  /** Дараагийнх нь ижил хүн, ижил цаг: цагийг доор нь нэг л удаа. */
  sameNext: boolean;
  time: string;
}
export function toLines(messages: readonly ChatMessage[], now: number, timezone: string): Line[] {
  // Сүлжээгүй бичсэн нь дараа нь ирдэг: өдөр дарааллын дагуу, серверт ирснээр.
  let day: string | null = null;
  const lines = messages.map((message, i): Line => {
    const label = dayLabel(message.received_at, now, timezone);
    const before = messages[i - 1];
    const fresh = label !== day;
    day = label;
    return {
      message,
      day: fresh ? label : null,
      first: fresh || before?.sender !== message.sender || before.author !== message.author,
      sameNext: false,
      time: clock(timeOf(message), timezone),
    };
  });
  return lines.map((l, i) => {
    const next = lines[i + 1];
    return { ...l, sameNext: next !== undefined && !next.first && next.time === l.time };
  });
}
