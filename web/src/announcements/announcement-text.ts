// Зарлалын нийтлэг бичвэр: харилцагчийн вэб, админ вэб хоёулаа.
import { t } from '@/i18n/t';
import { dateTime, userZone } from '@/ui/zone';

export const KINDS = ['release', 'notice', 'maintenance'] as const;
export type Kind = (typeof KINDS)[number];
export const KIND_LABEL: Record<Kind, string> = {
  release: t('Шинэчлэл'),
  notice: t('Зарлал'),
  maintenance: t('Засвар'),
};

/** «2027-01-05 02:00–04:00»; өөр өдөр дуусвал хоёр огноо. */
export function workText(from: string, until: string, tz = userZone()): string {
  const [a, b] = [dateTime(Date.parse(from), tz), dateTime(Date.parse(until), tz)];
  return a.slice(0, 10) === b.slice(0, 10)
    ? `${a.slice(0, 16)}–${b.slice(11, 16)}`
    : `${a.slice(0, 16)} – ${b.slice(0, 16)}`;
}

export type Block = { type: 'p'; text: string } | { type: 'ul'; items: string[] };
/** Хоосон мөр — шинэ догол мөр, «- » — жагсаалт. HTML ойлгохгүй: бүгд энгийн бичвэр. */
export function blocks(body: string): Block[] {
  const out: Block[] = [];
  let open = false;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    const item = /^[-•*]\s+(.+)$/.exec(line)?.[1];
    const last = out.at(-1);
    if (!line) open = false;
    else if (item) {
      if (open && last?.type === 'ul') last.items.push(item);
      else out.push({ type: 'ul', items: [item] });
      open = true;
    } else {
      if (open && last?.type === 'p') last.text += `\n${line}`;
      else out.push({ type: 'p', text: line });
      open = true;
    }
  }
  return out;
}
