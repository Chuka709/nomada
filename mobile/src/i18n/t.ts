// Аппын хэл (ADR-0034). Түлхүүр нь монгол бичвэр өөрөө (`web/src/i18n/t.ts`-тэй ижил дүрэм). Орчуулга апптай хамт ирнэ:
// сүлжээгүй үед ч хэл солигдоно. Хуудас ачаалагдсанаас хойш өөрчлөгдөхгүй.
import { savedLanguage } from '@/capabilities/language';
import en from './en.json';
import ru from './ru.json';

export const LANGUAGES = ['mn', 'en', 'ru'] as const;
export type Language = (typeof LANGUAGES)[number];
export const LANGUAGE_NAME: Record<Language, string> = { mn: 'Монгол', en: 'English', ru: 'Русский' };

type Plural = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };
export type Catalog = Record<string, string | Plural>;
export const CATALOGS: Record<Exclude<Language, 'mn'>, Catalog> = { en, ru };

const saved = savedLanguage();
export const language: Language = LANGUAGES.find((l) => l === saved) ?? 'mn';

type Arg = string | number;
export function translate(lang: Language, key: string, args: readonly Arg[]): string {
  const found = lang === 'mn' ? undefined : CATALOGS[lang][key];
  // `#`-ийн ард нь утга ялгах тэмдэглэгээ.
  const text =
    found === undefined
      ? key.replace(/#[^#\s]+$/, '')
      : typeof found === 'string'
        ? found
        : (found[new Intl.PluralRules(lang).select(Number(args[0]))] ?? found.other);
  return args.length === 0 ? text : text.replace(/\{(\d)\}/g, (_, i: string) => String(args[Number(i)] ?? ''));
}
/** `t('{0} зураг', n)`. Түлхүүр нь зөвхөн бэлэн бичвэр: тест кодоос уншиж орчуулгыг шалгана. */
export const t = (key: string, ...args: readonly Arg[]): string => translate(language, key, args);
