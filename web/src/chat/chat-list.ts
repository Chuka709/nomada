// Чатын жагсаалтын цэвэр хэсэг: нэгтгэх, өдрөөр бүлэглэх, цаг.
import { localeTag, t } from '@/i18n/t';
import { dateTime } from '@/reports/report-format';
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

const DAY_MS = 86_400_000;
/** Байгууллагын цагийн бүсээр: захиалга, маршрут, жолоочийн апптай ижил. */
const parts = (ms: number, tz: string): { date: string; time: string } => {
  const [date = '', time = ''] = dateTime(ms, tz).split(' ');
  return { date, time: time.slice(0, 5) };
};
export const clock = (iso: string, tz: string): string => parts(Date.parse(iso), tz).time;
const daysAgo = (iso: string, now: number, tz: string): number =>
  Math.round((Date.parse(parts(now, tz).date) - Date.parse(parts(Date.parse(iso), tz).date)) / DAY_MS);
export function dayLabel(iso: string, now: number, tz: string): string {
  const days = daysAgo(iso, now, tz);
  if (days <= 0) return t('Өнөөдөр');
  if (days === 1) return t('Өчигдөр');
  const day = parts(Date.parse(iso), tz).date;
  const [y = '', m = '', d = ''] = day.split('-');
  const thisYear = parts(now, tz).date.startsWith(y);
  // Сарын нэр, дараалал хэл бүрд өөр. Монголыг хөтөч бүр адил бичдэггүй тул өөрсдөө.
  if (localeTag() !== 'mn-MN')
    return new Date(day).toLocaleDateString(localeTag(), {
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC',
      ...(thisYear ? {} : { year: 'numeric' }),
    });
  // i18n-raw
  const date = `${String(Number(m))}-р сарын ${String(Number(d))}`;
  // i18n-raw
  const full = `${y} оны ${date}`;
  return thisYear ? date : full;
}
/** Жагсаалтад: өнөөдрийнх цагаар, бусад нь өдрөөр. */
export function shortWhen(iso: string, now: number, tz: string): string {
  const days = daysAgo(iso, now, tz);
  if (days <= 0) return clock(iso, tz);
  return days === 1 ? t('Өчигдөр') : parts(Date.parse(iso), tz).date.slice(5);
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
export function toBlocks(messages: readonly Message[], readTo: number, now: number, tz: string): Block[] {
  const out: Block[] = [];
  let day: string | null = null;
  let seenFresh = false;
  let last: Message | undefined;
  for (const m of messages) {
    const label = dayLabel(m.received_at, now, tz);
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
