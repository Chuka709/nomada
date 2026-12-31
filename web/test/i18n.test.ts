// Орчуулга бүрэн эсэх (ADR-0031 §6): кодын бүх `t('…')` хоёр хэлд байна, хувьсагч таарна, илүү түлхүүргүй.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';
import en from '@/i18n/en.json';
import ru from '@/i18n/ru.json';
import { type Catalog, t, translate } from '@/i18n/t';

/** Орчуулж дууссан хэсэг: энд `t`-гүй монгол бичвэр байж болохгүй. */
const DONE =
  /^src\/(units|track|map|multi|shell|ui|alerts|notifications|drivers|geofences|places|orders|routes|chat|messages|reports|sensors|commands|network|audit|billing|installations|data-exports|settings|users|api-keys|sessions|logins|help|support|support-view|today|announcements|realtime|addresses|preferences|app)\//;
/** Серверийн хариу, жолоочийн апп, хөгжүүлэгчийн хуудас: дараагийн PR-ууд. */
const LATER = /^src\/app\/(api|auth|dev|m|i18n|support-view\/open)\/|^src\/app\/layout\.tsx$/;
const CYRILLIC = /[\u0400-\u04FF]/;
const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'src'], { encoding: 'utf8' })
  .split('\n')
  .filter((f) => /\.tsx?$/.test(f));

const keys = new Set<string>();
const raw: string[] = [];
const dynamic: string[] = [];
const servers: string[] = [];
for (const f of files) {
  const text = readFileSync(f, 'utf8');
  const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true);
  // Файлд `t` нэртэй өөр хувьсагч байвал `t as tr` гэж импортолдог.
  const name = /import \{[^}]*\bt as tr\b[^}]*\} from '@\/i18n\/t'/.test(text)
    ? 'tr'
    : /import \{[^}]*\bt\b[^}]*\} from '@\/i18n\/t'/.test(text)
      ? 't'
      : null;
  const strict = DONE.test(f) && !LATER.test(f);
  const at = (n: ts.Node): string => `${f}:${String(sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1)}`;
  const visit = (n: ts.Node): void => {
    if (ts.isTypeNode(n)) return;
    if (ts.isVariableStatement(n)) {
      const notes = ts.getLeadingCommentRanges(text, n.pos) ?? [];
      if (notes.some((c) => text.slice(c.pos, c.end).includes('i18n-raw'))) return;
    }
    if (ts.isCallExpression(n)) {
      const callee = n.expression.getText(sf);
      if (callee.startsWith('console.')) return;
      const key = n.arguments[0];
      if (callee === name) {
        if (key && ts.isStringLiteralLike(key)) keys.add(key.text);
        else dynamic.push(at(n));
        n.arguments.slice(1).forEach(visit);
        return;
      }
    }
    if (
      strict &&
      (ts.isStringLiteralLike(n) ||
        ts.isJsxText(n) ||
        ts.isTemplateHead(n) ||
        ts.isTemplateMiddle(n) ||
        ts.isTemplateTail(n)) &&
      CYRILLIC.test(n.text)
    )
      raw.push(`${at(n)} ${n.text.trim()}`);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (/^src\/app\/.*(page|layout)\.tsx$/.test(f)) {
    // Хуудаснаас шууд дуудсан компонент серверт зурагдана: тэнд `t` үргэлж монгол.
    for (const m of text.matchAll(/from '@\/([^']+)'/g)) {
      const path = `src/${m[1] ?? ''}.tsx`;
      if (!files.includes(path)) continue;
      const used = readFileSync(path, 'utf8');
      if (!used.startsWith("'use client'") && /\btr?\('/.test(used)) servers.push(path);
    }
  }
}
const marks = (s: string): string => [...new Set(s.match(/\{\d\}/g))].sort().join();
const forms = (v: Catalog[string]): string[] => (typeof v === 'string' ? [v] : Object.values(v));

describe('орчуулга', () => {
  it.each([
    ['en', en],
    ['ru', ru],
  ] as [string, Catalog][])('%s: түлхүүр бүрэн, илүүгүй; хувьсагч, захын зай таарна', (lang, text) => {
    expect(
      [...keys].filter((k) => !(k in text)),
      'орчуулгагүй',
    ).toEqual([]);
    expect(
      Object.keys(text).filter((k) => !keys.has(k)),
      'ашиглагдаагүй',
    ).toEqual([]);
    for (const [k, v] of Object.entries(text)) {
      for (const f of forms(v)) {
        expect(marks(f), k).toBe(marks(k));
        expect(f.trim(), k).not.toBe('');
      }
      if (typeof v !== 'string')
        expect(Object.keys(v), k).toEqual(
          expect.arrayContaining(lang === 'en' ? ['one', 'other'] : ['one', 'few', 'many', 'other']),
        );
    }
    if (lang === 'en')
      expect(
        Object.values(text)
          .flatMap(forms)
          .filter((f) => CYRILLIC.test(f.replace(/“(Нэр|Улсын дугаар|Хүргэх хаяг|Код)”/g, ''))),
      ).toEqual([]);
  });
  it('түлхүүр бэлэн бичвэр, дууссан хэсэгт `t`-гүй монгол бичвэр үгүй, серверт зурагдах компонентод `t` үгүй', () => {
    expect(dynamic).toEqual([]);
    expect(raw).toEqual([]);
    expect([...new Set(servers)]).toEqual([]);
  });
});

describe('t', () => {
  afterEach(() => {
    globalThis.__nomada_i18n = undefined;
  });
  it('монгол: түлхүүр өөрөө, `#` тэмдэглэгээ харагдахгүй, хоосон хувьсагч алга болно', () => {
    expect(t('{0} машин{1}', 3, false)).toBe('3 машин');
    expect(t('Зам#хуудас')).toBe('Зам');
    expect(t('№#1 зүйл')).toBe('№#1 зүйл');
  });
  it('олон тоо хэлнийхээ дүрмээр, форматалсан тоогоор ч', () => {
    const text = { '{0} цаг': { one: '{0} час', few: '{0} часа', many: '{0} часов', other: '{0} часа' } };
    const say = (n: string | number) => translate({ lang: 'ru', text }, '{0} цаг', [n]);
    expect([1, 3, 11, 21, '1 005', '2,5'].map(say)).toEqual([
      '1 час',
      '3 часа',
      '11 часов',
      '21 час',
      '1 005 часов',
      '2,5 часов',
    ]);
    expect(translate({ lang: 'en', text: {} }, 'Шинэ', [])).toBe('Шинэ');
  });
});
