import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { State } from '../src/checks.ts';
import { emptyHistory, type History, record } from '../src/history.ts';
import type { Note } from '../src/notes.ts';
import { lengthText, overall, percentText, renderPage, summary } from '../src/page.ts';

const NOW = Date.parse('2026-12-30T04:00:00Z');
const C = { intervalS: 60, webUrl: 'https://app.example.mn' };
function history(web: State, extra: Partial<History> = {}): History {
  const h = emptyHistory();
  for (const m of [2, 1, 0]) record(h, { states: { web, login: 'ok' }, maintenance: null }, NOW - m * 60_000, 60);
  return { ...h, ...extra };
}
const open: Note = { id: 1, title: '<b>Саатал</b>', opened: NOW, closed: null, updates: [{ at: NOW, text: 'Шалгаж <script>' }] };

describe('renderPage', () => {
  it('ерөнхий гарчиг төлөв бүрд', () => {
    const work = { id: 'a', title: 'Сервер "шинэчлэх"', from: NOW - 1, until: NOW + 3_600_000 };
    assert.equal(overall(emptyHistory(), C, NOW), 'starting');
    assert.equal(overall(history('ok'), C, NOW), 'ok');
    assert.equal(overall(history('slow'), C, NOW), 'slow');
    assert.equal(overall(history('down'), C, NOW), 'down');
    assert.equal(overall(history('unknown'), C, NOW), 'unknown');
    assert.equal(overall(history('down', { maintenance: [work] }), C, NOW), 'maintenance');
    assert.equal(overall(history('ok'), C, NOW + 301_000), 'stale');
    assert.match(renderPage(history('down', { maintenance: [work] }), [], C, NOW), /Сервер &#34;шинэчлэх&#34;[\s\S]*12-р сарын 30, 11:59 – 13:00 · явагдаж байна/);
  });
  it('шалгалт зогссон бол хуучин «хэвийн»-ийг харуулахгүй', () => {
    const html = renderPage(history('ok'), [], C, NOW + 600_000);
    assert.match(html, /Төлөв шинэчлэгдэхгүй байна/);
    assert.doesNotMatch(html, /Хэвийн</);
    assert.deepEqual(summary(history('ok'), C, NOW + 600_000).components.map((x) => x.status), ['unknown', 'unknown']);
  });
  it('тайлбарын текст HTML болохгүй; нээлттэй тайлбар «хэвийн» гарчгийг орлоно', () => {
    const html = renderPage(history('ok'), [open], C, NOW);
    assert.doesNotMatch(html, /<b>Саатал|<script>/);
    assert.match(html, /<h1>Саатал бүртгэгдсэн, шийдэж байна<\/h1>/);
  });
  it('14 хоногоос хуучин саатал, тайлбар гарахгүй', () => {
    const old = NOW - 15 * 86_400_000;
    const h = history('ok', { outages: [{ component: 'web', state: 'down', from: old - 60_000, to: old }] });
    assert.match(renderPage(h, [{ ...open, closed: old }], C, NOW), /Саатал бүртгэгдээгүй/);
  });
  it('тохируулаагүй хэсэг гарахгүй', () => {
    assert.doesNotMatch(renderPage(history('ok'), [], C, NOW), /<h3>Газрын зураг/);
  });
});
it('хугацаа, хувь', () => {
  assert.deepEqual([20_000, 35 * 60_000, 120 * 60_000, 95 * 60_000].map(lengthText), ['1 мин', '35 мин', '2 цаг', '1 цаг 35 мин']);
  assert.equal(percentText(99.9999), '99.99 %');
  assert.equal(percentText(100), '100 %');
});
