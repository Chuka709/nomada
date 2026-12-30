// Интерфейсийн хэл (ADR-0031). Түлхүүр нь монгол бичвэр өөрөө; сервер талд, орчуулгагүй үед тэр хэвээр гарна.
export const LANGUAGES = ['mn', 'en', 'ru'] as const;
export type Language = (typeof LANGUAGES)[number];
export const LANGUAGE_NAME: Record<Language, string> = { mn: 'Монгол', en: 'English', ru: 'Русский' };
export const LANG_COOKIE = 'nomada_lang';
export const LANG_MAX_AGE_SEC = 365 * 86_400;

type Plural = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };
export type Catalog = Record<string, string | Plural>;
declare global {
  // `/i18n/<хэл>.js` Next-ийн кодоос өмнө тавина.
  var __nomada_i18n: { lang: Language; text: Catalog } | undefined;
}

export const parseLanguage = (raw: string | undefined): Language => LANGUAGES.find((l) => l === raw) ?? 'mn';
/** Энэ хуудасны хэл: ачаалснаас хойш өөрчлөгдөхгүй. */
export const language = (): Language => globalThis.__nomada_i18n?.lang ?? 'mn';
/** Тоо, огноо, эрэмбийн хэл. */
export const localeTag = (): string => ({ mn: 'mn-MN', en: 'en-GB', ru: 'ru-RU' })[language()];

const rules = new Map<Language, Intl.PluralRules>();
function plural(lang: Language, forms: Plural, first: unknown): string {
  let r = rules.get(lang);
  if (!r) rules.set(lang, (r = new Intl.PluralRules(lang)));
  // «1 234», «1,234» гэж бэлэн форматалсан тоо ч ирнэ.
  const n = typeof first === 'number' ? first : Number(String(first).replace(/[\s,\u00a0\u202f]/g, ''));
  return (Number.isNaN(n) ? undefined : forms[r.select(n)]) ?? forms.other;
}

type Arg = string | number | null | undefined | false;
const fill = (text: string, args: readonly Arg[]): string =>
  args.length === 0
    ? text
    : text.replace(/\{(\d)\}/g, (_, i: string) => {
        const a = args[Number(i)];
        return a === null || a === undefined || a === false ? '' : String(a);
      });

export function translate(
  at: { lang: Language; text: Catalog } | undefined,
  key: string,
  args: readonly Arg[],
): string {
  const found = at?.text[key];
  // `#`-ийн ард нь утга ялгах тэмдэглэгээ.
  if (at === undefined || found === undefined) return fill(key.replace(/#[^#\s]+$/, ''), args);
  return fill(typeof found === 'string' ? found : plural(at.lang, found, args[0]), args);
}
/** `t('{0} машин', n)`. Түлхүүр нь зөвхөн бэлэн бичвэр байна: тест кодоос уншиж орчуулгыг шалгана. */
export const t = (key: string, ...args: readonly Arg[]): string => translate(globalThis.__nomada_i18n, key, args);

const cookieLanguage = (): Language =>
  parseLanguage(
    document.cookie
      .split('; ')
      .find((c) => c.startsWith(`${LANG_COOKIE}=`))
      ?.slice(LANG_COOKIE.length + 1),
  );

/** `/v1/me`-ийн хэл cookie-гоос өөр бол солиод дахин ачаална. */
export function rememberLanguage(want: Language): void {
  // Хуудасны хэлтэй биш cookie-тэй нь: орчуулгын файл ачаалагдаагүй үед төгсгөлгүй дахин ачаалахгүй.
  if (want === cookieLanguage()) return;
  const secure = window.location.protocol === 'https:' ? '; secure' : '';
  document.cookie = `${LANG_COOKIE}=${want}; path=/; max-age=${String(LANG_MAX_AGE_SEC)}; samesite=lax${secure}`;
  // Cookie хаалттай хөтөч: дахин ачаалбал төгсгөлгүй давтагдана.
  if (cookieLanguage() === want) window.location.reload();
}
