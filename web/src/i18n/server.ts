// Хүсэлтийн хэл: хуудасны гарчиг, орчуулгын файлын хаяг (ADR-0031).
import 'server-only';
import { createHash } from 'node:crypto';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import en from './en.json';
import ru from './ru.json';
import { type Catalog, LANG_COOKIE, type Language, parseLanguage, translate } from './t';

export const CATALOGS: Record<Exclude<Language, 'mn'>, Catalog> = { en, ru };
const script = (lang: 'en' | 'ru'): string =>
  `globalThis.__nomada_i18n=${JSON.stringify({ lang, text: CATALOGS[lang] })}`;
export const SCRIPTS = { en: script('en'), ru: script('ru') };
const version = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 12);
const VERSIONS = { en: version(SCRIPTS.en), ru: version(SCRIPTS.ru) };
export const scriptUrl = (lang: 'en' | 'ru'): string => `/i18n/${lang}.js?v=${VERSIONS[lang]}`;

export const requestLanguage = async (): Promise<Language> => parseLanguage((await cookies()).get(LANG_COOKIE)?.value);

/** Хөтчид JS илгээхгүй хуудсанд: сервер дээр шууд орчуулна. */
export async function serverText(): Promise<(key: string) => string> {
  const lang = await requestLanguage();
  return (key) => (lang === 'mn' ? key : translate({ lang, text: CATALOGS[lang] }, key, []));
}

/** `export const generateMetadata = pageTitle(t('Жолооч'))`: сервер дээр `t` түлхүүрээ буцаана. */
export const pageTitle = (title: string) => async (): Promise<Metadata> => {
  return { title: `${(await serverText())(title)} — Nomada` };
};
