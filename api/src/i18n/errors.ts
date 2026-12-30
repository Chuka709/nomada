// API-ийн алдааны `detail`, `errors[].message` хүсэлтийн хэлээр (ADR-0033). Код алдаагаа монголоор шиднэ; энд түлхүүрээр нь,
// хувьсагчтай бол загвараар нь (`{0}-аас ихгүй`) таньж орчуулна. Танихгүй бичвэр (zod-ийн англи г.м.) хэвээр.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Language, LANGUAGES } from './t';

/** Талбарын нэр, `stops.0.kind: ` гэх мэт: орчуулагдахгүй, түлхүүрт орохгүй. */
export const FIELD_PREFIX = /^[\w.[\]{}]+(?:, [\w.]+)*: /;

interface Pattern {
  test: RegExp;
  /** Хувьсагчаас бусад тэмдэгтийн тоо: олон загвар таарвал хамгийн тодорхойг нь авна. */
  weight: number;
  text: string;
}
interface Texts {
  exact: Map<string, string>;
  patterns: Pattern[];
}
export const errorCatalog = (lang: Exclude<Language, 'mn'>): Record<string, string> =>
  JSON.parse(readFileSync(join(__dirname, '..', '..', 'assets', 'i18n', `errors.${lang}.json`), 'utf8')) as Record<string, string>;

const loaded = new Map<Language, Texts>();
function texts(lang: Exclude<Language, 'mn'>): Texts {
  let c = loaded.get(lang);
  if (c) return c;
  c = { exact: new Map(), patterns: [] };
  for (const [key, text] of Object.entries(errorCatalog(lang))) {
    if (!key.includes('{0}')) c.exact.set(key, text);
    else {
      const parts = key.split(/\{\d\}/).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      c.patterns.push({ test: new RegExp(`^${parts.join('(.+?)')}$`, 's'), weight: parts.join('').length, text });
    }
  }
  c.patterns.sort((a, b) => b.weight - a.weight);
  loaded.set(lang, c);
  return c;
}

function whole(c: Texts, message: string): string | undefined {
  const exact = c.exact.get(message);
  if (exact !== undefined) return exact;
  const prefix = FIELD_PREFIX.exec(message)?.[0];
  if (prefix) {
    const rest = whole(c, message.slice(prefix.length));
    return rest === undefined ? undefined : prefix + rest;
  }
  for (const p of c.patterns) {
    const m = p.test.exec(message);
    if (m) return p.text.replace(/\{(\d)\}/g, (_, i: string) => m[Number(i) + 1] ?? '');
  }
  // «№ 12: өөр маршрутад орсон байна».
  const at = message.indexOf(': ');
  const rest = at > 0 ? whole(c, message.slice(at + 2)) : undefined;
  return rest === undefined ? undefined : message.slice(0, at + 2) + rest;
}

export function translateError(lang: Language, message: string): string {
  if (lang === 'mn') return message;
  const c = texts(lang);
  // Олон талбарын алдаа `; `-ээр залгагдсан ирнэ. Нэг нь ч танигдаагүй бол `; ` нь хэрэглэгчийн өгсөн нэр дотор байж болно.
  const parts = message.split('; ').map((s) => [s, whole(c, s)] as const);
  if (parts.some(([, x]) => x === undefined)) {
    const all = whole(c, message);
    if (all !== undefined) return all;
  }
  return parts.map(([s, x]) => x ?? s.split(', ').map((y) => whole(c, y) ?? y).join(', ')).join('; ');
}

/** `Accept-Language`-ийн эхний дэмжигдсэн хэл; байхгүй бол монгол. */
export function acceptLanguage(header: string | undefined): Language {
  for (const part of (header ?? '').slice(0, 200).split(',')) {
    const tag = part.trim().slice(0, 2).toLowerCase();
    const lang = LANGUAGES.find((l) => l === tag);
    if (lang) return lang;
  }
  return 'mn';
}
