// Хөгжүүлэгчийн баримт (`/developers`): гэрээтэйгээ таарна, бүрэн орчуулагдсан, жишээ нь бодит хэлбэртэй.
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { DocsPage } from '@/api-docs/DocsPage';
import { EXAMPLES } from '@/api-docs/examples';
import { Guide } from '@/api-docs/Guide';
import { OperationView } from '@/api-docs/OperationView';
import { pagingSamples, syncSamples } from '@/api-docs/recipes';
import { callUrl, samplesOf } from '@/api-docs/samples';
import { type Field, findOperation, GROUPS, inGroup, openApiFile, OPERATIONS } from '@/api-docs/spec';
import { DOC_TEXTS, type Say, sayer } from '@/api-docs/text';
import { ALERT_EVENT, verifySamples, WebhookGuide } from '@/api-docs/WebhookGuide';
import { apiDocsText } from '../scripts/api-docs.mjs';

const BASE = 'https://api.example';
const CYRILLIC = /[\u0400-\u04FF]/;
const pages = (say: Say): [string, ReactElement][] => [
  ['/developers', createElement(Guide, { base: BASE, say })],
  ['/developers/webhooks', createElement(WebhookGuide, { say })],
  ...OPERATIONS.map((op): [string, ReactElement] => [
    `/developers/${op.slug}`,
    createElement(OperationView, { op, base: BASE, say }),
  ]),
];
const render = (say: Say, lang: 'mn' | 'en' | 'ru') =>
  pages(say).map(([current, children]) => ({
    current,
    html: renderToStaticMarkup(DocsPage({ say, lang, current, children })),
  }));

/** Хариуны бүх талбар баримтад байгаа, заавал ирэх талбар бүр жишээнд байгаа эсэх. */
function mismatches(fields: readonly Field[], value: unknown, at: string): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => mismatches(fields, v, `${at}[${String(i)}]`));
  if (typeof value !== 'object' || value === null || fields.length === 0) return [];
  const any = fields.find((f) => f.name === '{id}');
  const known = new Map(fields.map((f) => [f.name, f]));
  return [
    ...Object.entries(value).flatMap(([k, v]) => {
      const f = known.get(k) ?? any;
      if (!f) return [`${at}.${k}: баримтад алга`];
      if (v === null) return f.nullable ? [] : [`${at}.${k}: null байж болохгүй`];
      if (f.values.length > 0 && typeof v === 'string' && !f.values.includes(v)) return [`${at}.${k}: ${v}`];
      if (f.type.startsWith('array') !== Array.isArray(v)) return [`${at}.${k}: ${f.type}`];
      return mismatches(f.children, v, `${at}.${k}`);
    }),
    ...fields.filter((f) => f.required && f !== any && !(f.name in value)).map((f) => `${at}.${f.name}: жишээнд алга`),
  ];
}

describe('API баримт', () => {
  it('гэрээнээс үүсгэсэн файл хоцроогүй (`pnpm api-docs`)', () => {
    expect(readFileSync('src/api-docs/openapi.json', 'utf8') === apiDocsText()).toBe(true);
  });

  it('үйлдэл бүр цэсэнд нэг удаа гарна', () => {
    const listed = GROUPS.flatMap((g) => inGroup(g.tags)).map((o) => o.slug);
    expect(listed.toSorted()).toEqual(OPERATIONS.map((o) => o.slug).toSorted());
    expect(new Set(listed).size).toBe(listed.length);
    expect(findOperation('list-units')?.path).toBe('/units');
    expect(findOperation('get-me')).toBeUndefined();
  });

  it('дотоод баримт, хүний эрхийн нэр гадагш гарахгүй', () => {
    expect(readFileSync('src/api-docs/openapi.json', 'utf8')).not.toMatch(
      /docs\/|ADR|positions\.view|orders\.manage|Valkey|ClickHouse|[Tt]enant/,
    );
  });

  it.each(OPERATIONS.map((o) => [o.id, o] as const))('%s: жишээ гэрээтэй таарна', (id, op) => {
    const e = EXAMPLES[id];
    expect(e).toBeDefined();
    if (op.result.length > 0) {
      expect(e?.response).toBeDefined();
      expect(mismatches(op.result, e?.response, id)).toEqual([]);
    } else if (op.media.length > 0) expect(e?.file).toBeDefined();
    else expect(e?.response, 'биегүй хариу').toBeUndefined();
    if (op.body.length > 0) expect(mismatches(op.body, e?.body, id)).toEqual([]);
    const names = (where: string) => op.params.filter((p) => p.in === where).map((p) => p.name);
    expect(Object.keys(e?.params ?? {})).toEqual(names('path'));
    expect(names('query')).toEqual(expect.arrayContaining(Object.keys(e?.query ?? {})));
    const must = op.params.filter((p) => p.in === 'query' && p.required).map((p) => p.name);
    expect(Object.keys(e?.query ?? {})).toEqual(expect.arrayContaining(must));
  });

  it.each(['en', 'ru'] as const)('%s: бүх хуудас бүрэн орчуулагдсан, илүү бичвэргүй', (lang) => {
    const used = new Set<string>();
    const missing = new Set<string>();
    const say = sayer(lang);
    render((text, ...args) => {
      if (CYRILLIC.test(text)) {
        used.add(text);
        if (!(text in DOC_TEXTS[lang])) missing.add(text);
      }
      return say(text, ...args);
    }, lang);
    // Хуудасны тайлбар (`<meta>`) гарчигтай хамт гардаг.
    used.add('GPS байрлал, аялал, анхааруулга, захиалгыг өөрийн системтэй холбох заавар');
    expect([...missing].join('\n')).toBe('');
    expect(
      Object.keys(DOC_TEXTS[lang])
        .filter((k) => !used.has(k))
        .join('\n'),
    ).toBe('');
    for (const [k, v] of Object.entries(DOC_TEXTS[lang])) {
      const text = typeof v === 'string' ? v : v.other;
      // Кодын нэр, холбоос орчуулгад алдагдвал заавар буруу болно.
      const marks = (s: string) => new Set(s.match(/`[^`<]+`|\]\([^)]+\)|\{\d\}/g));
      const lost = [...marks(k)].filter((m) => !marks(text).has(m) && !CYRILLIC.test(m));
      expect(lost, k).toEqual([]);
      if (lang === 'en') expect(text.replace('1234УБА', ''), k).not.toMatch(CYRILLIC);
    }
  });

  it('хуудас бүр inline скрипт, загваргүй; дотоод холбоос бүр байгаа хуудас руу', () => {
    const all = render(sayer('mn'), 'mn');
    const known = new Set([...all.map((p) => p.current), '/developers/openapi.json']);
    for (const { current, html } of all) {
      expect(html, current).not.toMatch(/<script|<style| style="/);
      expect(html, current).toContain('aria-current="page"');
      for (const [, href = ''] of html.matchAll(/href="(\/developers[^"#]*)/g)) expect(known, current).toContain(href);
    }
  });

  it('татах файлд бодит хаяг, зөвхөн түлхүүрийн үйлдлүүд', () => {
    const file = openApiFile(BASE);
    expect(file.servers).toEqual([{ url: `${BASE}/v1` }]);
    expect(Object.keys(file.paths)).toContain('/units');
    expect(Object.keys(file.paths)).not.toContain('/me');
  });
});

describe('жишээ код', () => {
  it('хаягийн утгыг зөв хувиргана', () => {
    expect(
      callUrl(BASE, {
        method: 'GET',
        path: '/units/{unit_id}/track',
        params: { unit_id: 'a/b' },
        query: { from: '2026-12-01T00:00:00Z', q: 'А&b' },
      }),
    ).toBe(`${BASE}/v1/units/a%2Fb/track?from=2026-12-01T00:00:00Z&q=%D0%90%26b`);
  });

  it('биетэй хүсэлт хэл бүрийн тогтмолтой', () => {
    const [curl, ts, python] = samplesOf(BASE, {
      method: 'POST',
      path: '/x',
      body: { note: "it's", ok: true, none: null, items: [{ n: 1 }] },
    }).map((s) => s.code);
    expect(curl).toContain(`-X POST "${BASE}/v1/x"`);
    expect(curl).toContain(`it'\\''s`);
    expect(ts).toContain('ok: true,');
    expect(ts).toContain("method: 'POST'");
    expect(python).toContain('"ok": True,');
    expect(python).toContain('"none": None,');
    // Устгахад хариу хоосон (204): жишээ нь JSON уншихыг оролдвол унана.
    const gone = samplesOf(BASE, { method: 'DELETE', path: '/x' }).map((s) => s.code);
    expect(gone.join('\n')).not.toMatch(/json\(\)|data =/);
  });

  it('curl-ийн давталт эхний хуудсанд хоосон `after` илгээхгүй', () => {
    for (const [curl] of [pagingSamples(BASE), syncSamples(BASE)]) {
      expect(curl?.code).toContain('${after:+&after=$after}"');
      expect(curl?.code).not.toContain('&after=$after"');
    }
  });

  it('webhook-ийн жишээ манай гарын үсгийг таньж, хуурамч, хуучныг татгалзана', () => {
    const code = verifySamples.find((s) => s.id === 'ts')?.code.split('const secret =')[0] ?? '';
    const js = ts.transpileModule(code, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const out: { isGenuine?: (secret: string, header: string, body: Buffer) => boolean } = {};
    runInNewContext(js, { exports: out, require: createRequire(import.meta.url), Buffer, Date, Math, Number });
    const body = Buffer.from(JSON.stringify(ALERT_EVENT));
    // api/src/notify/webhook-sender.ts `sign`-тай ижил.
    const sign = (secret: string, t: number) =>
      `t=${String(t)},v1=${createHmac('sha256', secret)
        .update(`${String(t)}.${body.toString('utf8')}`)
        .digest('hex')}`;
    const now = Math.floor(Date.now() / 1000);
    expect(out.isGenuine?.('s', sign('s', now), body)).toBe(true);
    expect(out.isGenuine?.('s', sign('other', now), body)).toBe(false);
    expect(out.isGenuine?.('s', sign('s', now - 400), body)).toBe(false);
    expect(out.isGenuine?.('s', sign('s', now), Buffer.concat([body, Buffer.from(' ')]))).toBe(false);
    expect(out.isGenuine?.('s', '', body)).toBe(false);
  });
});
