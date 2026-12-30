import { type Article, ARTICLES, type Block } from './articles';

export type Piece = { text: string } | { label: string } | { text: string; href: string };
/** `[бичиг](/зам)` ба «товч»-ийг салгана; англи орчуулгад “товч”. */
export function pieces(line: string): Piece[] {
  const out: Piece[] = [];
  let at = 0;
  for (const m of line.matchAll(/\[([^\]]+)\]\((\/[^)]*)\)|[«“]([^»”]+)[»”]/g)) {
    if (m.index > at) out.push({ text: line.slice(at, m.index) });
    out.push(m[3] === undefined ? { text: m[1] ?? '', href: m[2] ?? '/' } : { label: m[3] });
    at = m.index + m[0].length;
  }
  if (at < line.length) out.push({ text: line.slice(at) });
  return out;
}

export const lines = (body: readonly Block[]): string[] =>
  body.flatMap((b) => (typeof b === 'string' ? [b] : 'steps' in b ? [...b.steps] : [...b.list]));

const plain = (line: string): string =>
  pieces(line)
    .map((p) => ('label' in p ? p.label : p.text))
    .join('');
// i18n-raw
const fold = (s: string): string => s.toLowerCase().replaceAll('ё', 'е');
const INDEX = ARTICLES.map((a) => ({
  a,
  title: fold(a.title),
  words: fold(`${a.about} ${a.words}`),
  body: fold(lines(a.body).map(plain).join(' ')),
}));

/** Нөхцөл залгасан үг («машиныг») үндсээрээ («машин») олдоно. */
const stems = (word: string): string[] => (word.length > 5 ? [word, word.slice(0, -2)] : [word]);

/** Бүх үг таарсан нийтлэл; гарчгаар таарсан нь эхэнд. */
export function searchHelp(query: string): Article[] {
  const words = fold(query)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1);
  if (words.length === 0) return [];
  return INDEX.map(({ a, title, words: extra, body }) => {
    let score = 0;
    for (const w of words) {
      const hit = (text: string): boolean => stems(w).some((s) => text.includes(s));
      const s = hit(title) ? 5 : hit(extra) ? 3 : hit(body) ? 1 : 0;
      if (s === 0) return { a, score: 0 };
      score += s;
    }
    return { a, score };
  })
    .filter((r) => r.score > 0)
    .sort((x, y) => y.score - x.score)
    .map((r) => r.a);
}

/** Аль хуудаснаас ирсэнд тохирох. */
export const helpFor = (page: string | null): Article[] =>
  page ? ARTICLES.filter((a) => a.pages?.includes(page)) : [];
