// Аппын орчуулга бүрэн эсэх (ADR-0034): кодын `t('…')` бүр хоёр хэлд байна, `t`-гүй монгол бичвэр үлдээгүй.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { CATALOGS, type Catalog, translate } from '@/i18n/t';

const CYRILLIC = /[\u0400-\u04FF]/;
/** Хөгжүүлэгчид зориулсан алдаа, хэлний өөрийн нэр. */
const SKIP =
  /^src\/(i18n\/|capabilities\/(index|index\.web|push\.web|photo\.web|store\.web|update\.web|types|Scanner)\.tsx?$)/;
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => (statSync(`${dir}/${f}`).isDirectory() ? walk(`${dir}/${f}`) : [`${dir}/${f}`]));

const keys = new Set<string>();
const raw: string[] = [];
for (const f of walk('src').filter((x) => /\.tsx?$/.test(x) && !SKIP.test(x))) {
  const text = readFileSync(f, 'utf8');
  const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true);
  const name = /\bt as tr\b/.test(text) ? 'tr' : 't';
  const visit = (n: ts.Node): void => {
    if (ts.isTypeNode(n)) return;
    if (
      ts.isStatement(n) &&
      ts.getLeadingCommentRanges(text, n.pos)?.some((c) => text.slice(c.pos, c.end).includes('i18n-raw'))
    )
      return;
    if (ts.isCallExpression(n) && n.expression.getText(sf) === name) {
      const [key, ...args] = n.arguments;
      if (key && ts.isStringLiteralLike(key)) keys.add(key.text);
      else raw.push(`${f}: бэлэн бичвэр биш түлхүүр`);
      args.forEach(visit);
      return;
    }
    if (
      (ts.isStringLiteralLike(n) || ts.isJsxText(n) || ts.isTemplateLiteralToken(n)) &&
      CYRILLIC.test(n.text) &&
      !n.text.startsWith('useWork:') &&
      n.text !== 'Хэл · Language · Язык'
    )
      raw.push(`${f}: ${n.text.trim()}`);
    ts.forEachChild(n, visit);
  };
  visit(sf);
}
const marks = (s: string): string => [...new Set(s.match(/\{\d\}/g))].sort().join();
const forms = (v: Catalog[string]): string[] => (typeof v === 'string' ? [v] : Object.values(v));

describe('орчуулга', () => {
  it('t-гүй монгол бичвэр алга', () => {
    expect(raw).toEqual([]);
  });
  it.each(['en', 'ru'] as const)('%s: бүрэн, илүүгүй, хувьсагч таарна', (lang) => {
    const c = CATALOGS[lang];
    expect([...keys].filter((k) => !(k in c))).toEqual([]);
    expect(Object.keys(c).filter((k) => !keys.has(k))).toEqual([]);
    for (const [k, v] of Object.entries(c)) {
      if (typeof v !== 'string')
        expect(Object.keys(v).sort()).toEqual(lang === 'en' ? ['one', 'other'] : ['few', 'many', 'one', 'other']);
      for (const x of forms(v)) {
        expect(marks(x), k).toBe(marks(k));
        expect(x.trim(), k).toBe(x);
        expect(x, k).not.toMatch(lang === 'en' ? CYRILLIC : /[өүӨҮ]/);
      }
    }
  });
  it('олон тоо, утга ялгах тэмдэглэгээ', () => {
    expect(translate('mn', 'Холболт#утас', [])).toBe('Холболт');
    expect([1, 3, 5].map((n) => translate('ru', '{0} минут хүлээлээ. Дараахыг шалгаарай', [n]))).toEqual([
      'Прошла 1 минута. Проверьте следующее',
      'Прошло 3 минуты. Проверьте следующее',
      'Прошло 5 минут. Проверьте следующее',
    ]);
  });
});
