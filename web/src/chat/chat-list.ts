// Чатын жагсаалтын цэвэр хэсэг: нэгтгэх, өдрөөр бүлэглэх, цаг. Цаг хөтчийн бүсээр (жолоочийн самбартай ижил).
import type { Message, Read } from './chat-api';

/** Дохио, асуулга, илгээлтийн хариу давхцаж ирдэг: `seq`-ээр нэг удаа, өсөхөөр. */
export function mergeMessages(old: readonly Message[], more: readonly Message[]): Message[] {
  const all = new Map(old.map((m) => [m.seq, m]));
  for (const m of more) all.set(m.seq, m);
  return [...all.values()].sort((a, b) => a.seq - b.seq);
}
/** Уншсан тэмдэг буцаж багасахгүй: хоцорч ирсэн хариу шинийг дарахгүй. */
export const mergeRead = (a: Read, b: Read): Read => ({
  driver: Math.max(a.driver, b.driver),
  staff: Math.max(a.staff, b.staff),
});

const pad = (n: number): string => String(n).padStart(2, '0');
export const clock = (iso: string): string => {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const startOfDay = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
export function dayLabel(iso: string, now: number): string {
  const d = new Date(iso);
  const days = Math.round((startOfDay(new Date(now)) - startOfDay(d)) / 86_400_000);
  if (days === 0) return 'Өнөөдөр';
  if (days === 1) return 'Өчигдөр';
  const date = `${String(d.getMonth() + 1)}-р сарын ${String(d.getDate())}`;
  return d.getFullYear() === new Date(now).getFullYear() ? date : `${String(d.getFullYear())} оны ${date}`;
}
/** Жагсаалтад: өнөөдрийнх цагаар, бусад нь өдрөөр. */
export function shortWhen(iso: string, now: number): string {
  const label = dayLabel(iso, now);
  if (label === 'Өнөөдөр') return clock(iso);
  if (label === 'Өчигдөр') return label;
  const d = new Date(iso);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Үүнээс удаан хоцорсон бол бичсэн, ирсэн хоёр цагийг хоёуланг нь харуулна. */
const LATE_MS = 5 * 60_000;
export const isLate = (m: Pick<Message, 'written_at' | 'received_at'>): boolean =>
  Date.parse(m.received_at) - Date.parse(m.written_at) > LATE_MS;

const GROUP_MS = 5 * 60_000;
export interface Block {
  key: string;
  /** Шинэ өдөр эхэлсэн бол гарчиг. */
  day: string | null;
  /** Эндээс уншаагүй нь эхэлнэ. */
  fresh: boolean;
  sender: Message['sender'];
  author: string | null;
  messages: Message[];
}
/** Нэг хүний дараалсан мессежийг нэг бүлэг. Дараалал, өдөр — серверт ирснээр. `readTo` — нээх үеийн уншсан хязгаар. */
export function toBlocks(messages: readonly Message[], readTo: number, now: number): Block[] {
  const out: Block[] = [];
  let day: string | null = null;
  let seenFresh = false;
  let last: Message | undefined;
  for (const m of messages) {
    const label = dayLabel(m.received_at, now);
    const newDay = label !== day;
    const fresh = !seenFresh && m.sender === 'driver' && m.seq > readTo;
    if (fresh) seenFresh = true;
    const block = out.at(-1);
    if (
      block &&
      last &&
      !newDay &&
      !fresh &&
      block.sender === m.sender &&
      block.author === m.author &&
      Date.parse(m.received_at) - Date.parse(last.received_at) < GROUP_MS
    ) {
      block.messages.push(m);
    } else {
      out.push({ key: m.id, day: newDay ? label : null, fresh, sender: m.sender, author: m.author, messages: [m] });
    }
    day = label;
    last = m;
  }
  return out;
}
