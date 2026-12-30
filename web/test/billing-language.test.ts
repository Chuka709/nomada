import { afterEach, describe, expect, it, vi } from 'vitest';

async function load(language: 'mn' | 'en' | 'ru') {
  vi.resetModules();
  vi.doMock('@/i18n/t', () => ({
    localeTag: () => ({ mn: 'mn-MN', en: 'en-GB', ru: 'ru-RU' })[language],
    t: (key: string) => key,
  }));
  return import('@/billing/module-text');
}
afterEach(() => {
  vi.doUnmock('@/i18n/t');
  vi.resetModules();
});

describe('сар, өдрийн нэр хэлээрээ', () => {
  it.each([
    ['mn', '2027 оны 1-р сар', '12-р сарын 31'],
    ['en', 'January 2027', '31 December'],
    ['ru', /^январь 2027/, '31 декабря'],
  ] as const)('%s', async (language, month, day) => {
    const { lastDay, monthName } = await load(language);
    if (typeof month === 'string') expect(monthName('2027-01-01')).toBe(month);
    else expect(monthName('2027-01')).toMatch(month);
    expect(lastDay('2027-01-01')).toBe(day);
  });
});
