// Серверийн орчуулга бүрэн эсэх (ADR-0032): дууссан файлын монгол бичвэр бүр хоёр хэлд байна, хувьсагч таарна, илүүгүй.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { type Catalog, catalog, MN, translator } from '../../src/i18n/t';

/** Энд бичсэн монгол бичвэр бүр түлхүүр: `t('…')` эсвэл `t(НЭР[x])`-ээр гарна. Залгасан (`${}`) монгол бичвэр байж болохгүй. */
const DONE = ['tables', 'compare', 'run-report', 'charts', 'pdf', 'files', 'driver-tables', 'driver-score', 'route-tables', 'sensor-table', 'idle-cost'].map((f) => `reports/${f}.ts`).concat('notify/messages.ts', 'sensors/presets.ts');
/** Бусад файл дахь `t('…')`. */
const ALSO = ['reports/reports.controller.ts', 'notify/email-sender.ts', 'notify/telegram.ts', 'common/measures.ts'];
const CYRILLIC = /[\u0400-\u04FF]/;
const keys = new Set<string>();
const glued: string[] = [];
for (const f of [...DONE, ...ALSO]) {
  const text = readFileSync(join(__dirname, '../../src', f), 'utf8');
  const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true);
  const visit = (n: ts.Node): void => {
    if (ts.isVariableStatement(n) && (ts.getLeadingCommentRanges(text, n.pos) ?? []).some((c) => text.slice(c.pos, c.end).includes('i18n-raw'))) return;
    if (ts.isStringLiteralLike(n) && CYRILLIC.test(n.text)) {
      const call = n.parent;
      if (DONE.includes(f) || (ts.isCallExpression(call) && /^(t|translator\(.*\))$/s.test(call.expression.getText(sf)))) keys.add(n.text);
    }
    if ((ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) && DONE.includes(f) && CYRILLIC.test(n.text)) glued.push(`${f}: ${n.text}`);
    ts.forEachChild(n, visit);
  };
  visit(sf);
}
const forms = (v: Catalog[string]): string[] => (typeof v === 'string' ? [v] : Object.values(v));
const marks = (s: string): string => [...new Set(s.match(/\{\d\}/g))].sort().join();

describe('серверийн орчуулга', () => {
  it.each(['en', 'ru'] as const)('%s: түлхүүр бүрэн, илүүгүй, хувьсагч таарна', (lang) => {
    const text = catalog(lang);
    expect([...keys].filter((k) => !(k in text)), 'орчуулгагүй').toEqual([]);
    expect(Object.keys(text).filter((k) => !keys.has(k)), 'ашиглагдаагүй').toEqual([]);
    for (const [k, v] of Object.entries(text)) {
      for (const f of forms(v)) {
        expect(marks(f), k).toBe(marks(k));
        expect(f.trim(), k).toBe(f);
        expect(f, k).not.toBe('');
      }
      if (typeof v !== 'string') expect(Object.keys(v), k).toEqual(expect.arrayContaining(lang === 'en' ? ['one', 'other'] : ['one', 'few', 'many', 'other']));
    }
    if (lang === 'en') expect(Object.values(text).flatMap(forms).filter((f) => CYRILLIC.test(f))).toEqual([]);
  });
  it('залгасан монгол бичвэр үгүй', () => {
    expect(glued).toEqual([]);
  });
  it('монгол: түлхүүр өөрөө; олон тоо форматалсан тоогоор ч', () => {
    expect([MN('{0} машин', 3), MN('Цэг#тоо'), MN('№#1 зүйл')]).toEqual(['3 машин', 'Цэг', '№#1 зүйл']);
    const ru = translator('ru');
    expect([1, 3, 11, 21, '1\u00a0002'].map((n) => ru('{0} мөр', n))).toEqual(['1 строка', '3 строки', '11 строк', '21 строка', '1\u00a0002 строки']);
    expect(translator('en')('Орчуулгагүй {0}', 1)).toBe('Орчуулгагүй 1');
  });
});
