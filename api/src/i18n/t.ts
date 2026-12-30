// Серверийн бичвэрийн хэл (ADR-0032). Түлхүүр нь монгол бичвэр өөрөө, вэбийнхтэй (ADR-0031) ижил дүрмээр. Нэг процесс олон
// хэрэглэгчийн ажлыг зэрэг хийдэг тул хэл глобал биш: `translator(lang)`-ийг дуудагч нь дамжуулна.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const LANGUAGES = ['mn', 'en', 'ru'] as const;
export type Language = (typeof LANGUAGES)[number];

type Plural = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };
export type Catalog = Record<string, string | Plural>;
/** `t('{0} машин', n)`. Олон тоог эхний хувьсагчаар сонгоно. `#`-ийн ард нь утга ялгах тэмдэглэгээ, гарахгүй. */
export type T = (key: string, ...args: readonly (string | number)[]) => string;

const catalogs = new Map<Language, Catalog>();
export function catalog(lang: Exclude<Language, 'mn'>): Catalog {
  let c = catalogs.get(lang);
  if (!c) catalogs.set(lang, (c = JSON.parse(readFileSync(join(__dirname, '..', '..', 'assets', 'i18n', `${lang}.json`), 'utf8')) as Catalog));
  return c;
}

const fill = (text: string, args: readonly (string | number)[]): string =>
  args.length === 0 ? text : text.replace(/\{(\d)\}/g, (_, i: string) => String(args[Number(i)] ?? ''));
const plain = (key: string): string => key.replace(/#[^#\s]+$/, '');

/** Монгол: түлхүүр өөрөө. */
export const MN: T = (key, ...args) => fill(plain(key), args);
export function translator(lang: Language): T {
  if (lang === 'mn') return MN;
  const text = catalog(lang);
  const rules = new Intl.PluralRules(lang);
  return (key, ...args) => {
    const found = text[key];
    if (found === undefined) return MN(key, ...args);
    if (typeof found === 'string') return fill(found, args);
    // «1 234» гэж бэлэн форматалсан тоо ч ирнэ.
    const n = Number(String(args[0]).replace(/[\s,\u00a0]/g, ''));
    return fill((Number.isNaN(n) ? undefined : found[rules.select(n)]) ?? found.other, args);
  };
}
