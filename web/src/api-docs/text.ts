// Баримтын орчуулга. Үндсэн толинд (`i18n/*.json`) оруулбал хэрэглэгч бүрийн хөтчид дэмий ачаалагдана: энд тусдаа,
// зөвхөн серверт. Бүрэн эсэхийг `test/api-docs.test.ts` шалгана.
import 'server-only';
import { requestLanguage } from '@/i18n/server';
import { type Catalog, type Language, translate } from '@/i18n/t';
import en from './texts.en.json';
import ru from './texts.ru.json';

export const DOC_TEXTS: Record<Exclude<Language, 'mn'>, Catalog> = { en, ru };
export type Say = (text: string, ...args: (string | number)[]) => string;
export const sayer =
  (lang: Language): Say =>
  (text, ...args) =>
    translate(lang === 'mn' ? undefined : { lang, text: DOC_TEXTS[lang] }, text, args);
export const requestSay = async (): Promise<Say> => sayer(await requestLanguage());
