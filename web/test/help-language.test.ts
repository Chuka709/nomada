// Тусламжийн орчуулга: товч, хуудасны нэр нь тухайн хэлний дэлгэц дээрхтэй ижил, холбоос хэвээр, хайлт ажиллана.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ARTICLES } from '@/help/articles';
import { lines, type Piece, pieces } from '@/help/search';
import en from '@/i18n/en.json';
import ru from '@/i18n/ru.json';
import type { Catalog, Language } from '@/i18n/t';

const TEXT: Record<Exclude<Language, 'mn'>, Catalog> = { en, ru };
async function load(lang: 'en' | 'ru') {
  globalThis.__nomada_i18n = { lang, text: TEXT[lang] };
  vi.resetModules();
  return { ...(await import('@/help/articles')), ...(await import('@/help/search')) };
}
afterEach(() => {
  globalThis.__nomada_i18n = undefined;
  vi.resetModules();
});
const names = (line: Piece[]): string[] =>
  line.flatMap((p) => ('label' in p ? [p.label] : 'href' in p ? [p.text] : []));
const hrefs = (line: Piece[]): string[] => line.flatMap((p) => ('href' in p ? [p.href] : [])).sort();

describe.each(['en', 'ru'] as const)('%s', (lang) => {
  /** `Бүлэг`, `Бүлэг#олон` хоёулаа дэлгэц дээр «Бүлэг». */
  const shown = (label: string): string[] =>
    Object.entries(TEXT[lang]).flatMap(([k, v]) =>
      typeof v === 'string' && k.replace(/#[^#\s]+$/, '') === label ? [v] : [],
    );
  it('нийтлэл дэх товч, хуудасны нэр дэлгэцийн орчуулгатай таарна', async () => {
    const translated = await load(lang);
    const wrong: string[] = [];
    ARTICLES.forEach((a, i) => {
      const after = lines(translated.ARTICLES[i]?.body ?? []).map(pieces);
      lines(a.body)
        .map(pieces)
        .forEach((line, j) => {
          const now = after[j] ?? [];
          expect(hrefs(now), a.slug).toEqual(hrefs(line));
          expect(names(now).length, `${a.slug}: ${names(line).join()}`).toBe(names(line).length);
          for (const label of names(line)) {
            const want = shown(label);
            if (want.length > 0 && !want.some((w) => names(now).includes(w)))
              wrong.push(`${a.slug}: ${label} → ${want.join(' / ')}`);
          }
        });
    });
    expect(wrong).toEqual([]);
  });
  it('хэрэглэгчийн хэлээр хайна', async () => {
    const { searchHelp } = await load(lang);
    const asks = {
      en: {
        'add vehicle': 'add-vehicle',
        offline: 'no-data',
        'forgot password': 'login-problems',
        telegram: 'notifications',
      },
      ru: {
        'добавить машину': 'add-vehicle',
        'нет связи': 'no-data',
        'забыл пароль': 'login-problems',
        счёт: 'billing',
      },
    }[lang];
    for (const [q, slug] of Object.entries(asks)) expect(searchHelp(q)[0]?.slug, q).toBe(slug);
  });
});
