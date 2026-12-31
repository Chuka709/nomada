import { describe, expect, it } from 'vitest';
import { best, exactFirst, findPages, PAGES } from '@/search/quick-search';

const units = ['Ачааны 28', '2885 ХОТ', 'Х-2885', 'Автобус'].map((name) => ({ name }));
const find = (q: string, max = 9): string[] => best(units, q, (u) => [u.name], max).map((u) => u.name);

describe('тааруулах', () => {
  it('зай, зураас, том жижиг үсэг хамаагүй; эхэлсэн нь түрүүнд', () => {
    expect(find('2885хот')).toEqual(['2885 ХОТ']);
    expect(find('28')).toEqual(['2885 ХОТ', 'Ачааны 28', 'Х-2885']);
    expect(find('28', 1)).toEqual(['2885 ХОТ']);
  });
  it('хоосон, зөвхөн тэмдэгт бол юу ч биш', () => {
    expect([find(''), find(' - '), find('ззз')]).toEqual([[], [], []]);
  });
});

it('яг таарсан бүлэг түрүүнд, бусдын дараалал хэвээр', () => {
  const hit = (key: string, exact = false) => ({ key, label: key, note: '', href: '/', exact });
  const groups = [{ hits: [hit('5208БУС')] }, { hits: [] }, { hits: [hit('522'), hit('520', true)] }];
  expect(exactFirst(groups).map((g) => g.hits[0]?.key)).toEqual(['522', '5208БУС', undefined]);
});

describe('хуудас', () => {
  it('тохиргоог нэрээр нь', () => {
    expect(findPages('webhook', null, 6).map((p) => p.href)).toEqual(['/settings/webhooks']);
  });
  it('унтраалттай модулийнхыг харуулахгүй', () => {
    expect(findPages('webhook', ['reports'], 6)).toEqual([]);
    expect(findPages('', ['reports'], 6).map((p) => p.href)).not.toContain('/orders');
  });
  it('хаяг давхардахгүй', () => {
    expect(new Set(PAGES.map((p) => p.href)).size).toBe(PAGES.length);
  });
});
