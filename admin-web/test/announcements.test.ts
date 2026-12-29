import { describe, expect, it } from 'vitest';
import { type Announcement, canEnd, toContent } from '@/announcements/announcements-api';

const TZ = 'Asia/Ulaanbaatar';
const NOW = Date.parse('2027-01-01T00:00:00Z');
const form = { title: 'Гарчиг', body: 'x', from: '2027-01-05T02:00', until: '2027-01-05T04:00' };

describe('зарлалын маягт', () => {
  it('төрөл бүрд зөвхөн өөрийн хугацаа явна', () => {
    expect(toContent({ ...form, kind: 'maintenance' }, NOW, TZ)).toMatchObject({
      work_from: '2027-01-04T18:00:00.000Z',
      until: '2027-01-04T20:00:00.000Z',
    });
    expect(toContent({ ...form, kind: 'notice' }, NOW, TZ)).toMatchObject({ work_from: null });
    expect(toContent({ ...form, kind: 'release' }, NOW, TZ)).toMatchObject({ work_from: null, until: null });
  });
  it('эрт дуусгах: зөвхөн гарч байгаа зарлал, эхэлсэн засвар', () => {
    const a = { state: 'live', work_from: null, until: '2027-01-05T00:00:00Z' } as Announcement;
    expect(canEnd(a, NOW)).toBe(true);
    expect(canEnd({ ...a, work_from: '2027-01-02T00:00:00Z' }, NOW)).toBe(false);
    expect(canEnd({ ...a, work_from: '2026-12-31T00:00:00Z' }, NOW)).toBe(true);
    expect(canEnd({ ...a, until: null }, NOW)).toBe(false);
    expect(canEnd({ ...a, state: 'ended' }, NOW)).toBe(false);
  });
  it('дутуу, урвуу, өнгөрсөн хугацаа', () => {
    expect(toContent({ ...form, kind: 'maintenance', from: '' }, NOW, TZ)).toMatch(/бүрэн/);
    expect(toContent({ ...form, kind: 'maintenance', from: form.until }, NOW, TZ)).toMatch(/эхлэхээс/);
    expect(toContent({ ...form, kind: 'notice', until: '2026-12-31T00:00' }, NOW, TZ)).toMatch(/өнгөрсөн/);
  });
});
