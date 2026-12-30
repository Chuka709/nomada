// Алдааны бичвэр бүр англи, орос орчуулгатай эсэх (ADR-0033): кодоос уншина. Түлхүүрт талбарын нэр (`days: `) орохгүй.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { acceptLanguage, errorCatalog, FIELD_PREFIX, translateError } from '../../src/i18n/errors';

const ROOT = join(__dirname, '../../src');
/** Хэрэглэгчид алдаа буцаадаггүй (процесс, админ, лог) эсвэл өөрийн орчуулгатай (тайлан, мэдэгдэл). */
const SKIP =
  /^(admin|clickhouse|config|db|dispatch|i18n|idp|notify|purge|reports|routing|seed|storage|usage|valkey)\/|^[\w-]*main\.ts$|^data-exports\/(datasets|download|exporter|zip-stream)\.ts$|^billing\/invoice-files\.ts$|^access\/(builtin-roles|flags)\.ts$|^sensors\/presets\.ts$|^common\/measures\.ts$/;
const CYRILLIC = /[\u0400-\u04FF]/;
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));

const keys = new Map<string, string>();
for (const path of files(ROOT)) {
  const f = path.slice(ROOT.length + 1).replaceAll('\\', '/');
  if (!f.endsWith('.ts') || SKIP.test(f)) continue;
  const text = readFileSync(path, 'utf8');
  const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true);
  const visit = (n: ts.Node): void => {
    if (ts.isVariableStatement(n) && (ts.getLeadingCommentRanges(text, n.pos) ?? []).some((c) => text.slice(c.pos, c.end).includes('i18n-raw'))) return;
    if (ts.isCallExpression(n) && /logger|\blog$|\.(warn|log|debug|error|onError)$/i.test(n.expression.getText(sf))) return;
    if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.SuperKeyword) return;
    // Програмын алдаа ба 5xx: `detail` гарахгүй.
    if (ts.isNewExpression(n) && /^(?!Csv)\w*Error$|^ServiceUnavailableException$/.test(n.expression.getText(sf))) return;
    const raw = ts.isStringLiteralLike(n)
      ? n.text
      : ts.isTemplateExpression(n)
        ? n.head.text + n.templateSpans.map((s, i) => `{${String(i)}}${s.literal.text}`).join('')
        : '';
    if (CYRILLIC.test(raw) && !/\b(SELECT|INSERT|UPDATE)\b/.test(raw)) {
      const order: string[] = [];
      const key = raw.replace(FIELD_PREFIX, '').replace(/\{\d\}/g, (m) => `{${String(order.includes(m) ? order.indexOf(m) : order.push(m) - 1)}}`);
      keys.set(key, f);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
}
const marks = (s: string): string => [...new Set(s.match(/\{\d\}/g))].sort().join();

describe('алдааны бичвэрийн орчуулга', () => {
  it.each(['en', 'ru'] as const)('%s: бүрэн, илүүгүй, хувьсагч таарна', (lang) => {
    const text = errorCatalog(lang);
    expect([...keys].filter(([k]) => !(k in text)).map(([k, f]) => `${f}: ${k}`), 'орчуулгагүй').toEqual([]);
    expect(Object.keys(text).filter((k) => !keys.has(k)), 'ашиглагдаагүй').toEqual([]);
    for (const [k, v] of Object.entries(text)) {
      expect(marks(v), k).toBe(marks(k));
      expect(v.trim(), k).toBe(v);
      expect(v, k).not.toBe('');
      expect(v, k).not.toMatch(lang === 'en' ? CYRILLIC : /[өүӨҮ]/);
    }
  });
  it('түлхүүр бүр бодит утгаар өөрийнхөөрөө танигдана', () => {
    const text = errorCatalog('en');
    const put = (s: string): string => s.replace(/\{(\d)\}/g, (_, i: string) => String(7 + Number(i)));
    for (const [k, v] of Object.entries(text)) expect(translateError('en', put(k)), k).toBe(put(v));
  });
  it('талбарын нэр, залгасан алдаа, хэрэглэгчийн нэр хэвээр; танихгүй бичвэр хэвээр', () => {
    expect(translateError('en', 'points: 100-аас ихгүй')).toBe('points: no more than 100');
    expect(translateError('en', 'days: бүхэл тоо; stops.0.kind: заавал')).toBe('days: must be a whole number; stops.0.kind: required');
    expect(translateError('en', '№ 12: өөр маршрутад орсон байна')).toBe('№ 12: is on another route');
    expect(translateError('ru', '«Хүргэлт» нэртэй мэдрэгч энэ машинд бүртгэлтэй')).toBe('У этой машины уже есть датчик «Хүргэлт»');
    expect(translateError('en', '«A; B» нэртэй мэдрэгч энэ машинд бүртгэлтэй')).toBe('This vehicle already has a sensor named “A; B”');
    expect(translateError('en', 'name: хоосон байж болохгүй; Invalid option')).toBe('name: cannot be empty; Invalid option');
    expect(translateError('en', 'Invalid input: expected string')).toBe('Invalid input: expected string');
    expect(translateError('mn', 'machine')).toBe('machine');
  });
  it('Accept-Language', () => {
    expect([undefined, '', 'de', 'en-US,ru;q=0.5', 'ru', 'de, en', 'mn'].map(acceptLanguage)).toEqual(['mn', 'mn', 'mn', 'en', 'ru', 'en', 'mn']);
  });
});
