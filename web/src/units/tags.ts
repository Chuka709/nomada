// Машины шошго (M01, M06): «Хөргүүртэй», «Түрээсийн». Том, жижиг үсгээр ялгаатай нь нэг шошго (API-тай ижил дүрэм).
import { localeTag, t } from '@/i18n/t';

export const MAX_TAGS = 10;
export const MAX_TAG_LENGTH = 30;
/** Нэг удаад шошго өгөх машины тоо (API-ийн хязгаар). */
export const MAX_TAG_UNITS = 1000;
export const tagKey = (tag: string): string => tag.toLocaleLowerCase('mn');
export const cleanTag = (s: string): string => s.replace(/\s+/g, ' ').trim();

export interface TagCount {
  tag: string;
  units: number;
}

/** Машинуудад хэрэглэж байгаа шошго, цагаан толгойн дарааллаар. */
export function countTags(units: Iterable<{ tags?: readonly string[] | undefined }>): TagCount[] {
  const by = new Map<string, TagCount>();
  for (const u of units) {
    for (const tag of u.tags ?? []) {
      const c = by.get(tagKey(tag));
      if (c) c.units += 1;
      else by.set(tagKey(tag), { tag, units: 1 });
    }
  }
  const coll = new Intl.Collator(localeTag(), { numeric: true, sensitivity: 'base' });
  return [...by.values()].sort((a, b) => coll.compare(a.tag, b.tag));
}

export const hasTag = (tags: readonly string[] | undefined, tag: string): boolean =>
  tags?.some((x) => tagKey(x) === tagKey(tag)) ?? false;

/** Сонгосон шүүлт; тэр шошго хаана ч үлдээгүй бол шүүлтгүй (`<select>`-д харагдахгүй шүүлт үлдэхгүй). */
export const activeTag = (tags: readonly TagCount[], tag: string): string =>
  (tag === '' ? undefined : tags.find((c) => tagKey(c.tag) === tagKey(tag)))?.tag ?? '';

/** Бичсэнийг нэмнэ: таслалаар хэд хэдийг зэрэг бичиж болно; байгаа бичлэгийг нь авна, давхардал орохгүй. */
export function addTags(
  value: readonly string[],
  text: string,
  known: readonly TagCount[],
): { tags: string[]; error?: string } {
  const tags = [...value];
  for (const raw of text.split(/[,;\n]/)) {
    const s = cleanTag(raw);
    if (s === '' || hasTag(tags, s)) continue;
    if (s.length > MAX_TAG_LENGTH) return { tags, error: t('{0} тэмдэгтээс ихгүй', MAX_TAG_LENGTH) };
    if (tags.length >= MAX_TAGS) return { tags, error: t('Хамгийн ихдээ {0} шошго', MAX_TAGS) };
    tags.push(known.find((k) => tagKey(k.tag) === tagKey(s))?.tag ?? s);
  }
  return { tags };
}
