// Байршил хуваалцах (ADR-0054): холбоосын хэлбэр, зочинд харагдах үг, хүчингүй холбоос.
import { describe, expect, it, vi } from 'vitest';
import {
  createLink,
  etaText,
  isStale,
  linkUrl,
  openLink,
  phaseText,
  type SharedLocation,
  tokenOf,
} from '@/share/share-api';

const TOKEN = `shr_${'a'.repeat(64)}`;
const NOW = new Date('2026-12-31T06:00:00Z');
const seen: SharedLocation = {
  organization: 'Байгууллага',
  title: 'Ачаа',
  expires_at: '2027-01-01T06:00:00Z',
  phase: 'on_way',
  position: { lat: 47.9, lon: 106.9, course_deg: 90, at: '2026-12-31T05:59:00Z' },
  moving: true,
  destination: { lat: 48, lon: 107 },
  eta: null,
};
const reply = (status: number, body: unknown = {}) =>
  vi.fn<typeof fetch>(() => Promise.resolve(Response.json(body, { status })));

describe('байршил хуваалцах', () => {
  it('үүсгэсэн холбоосын token буцаж уншигдана; өөр төрлийнх, эвдэрсэн нь үгүй', () => {
    const url = new URL(linkUrl('https://web.test', TOKEN));
    expect(url.pathname).toBe('/share');
    expect(tokenOf(url.hash)).toBe(TOKEN);
    for (const h of ['', `#exp_${'a'.repeat(64)}`, `#${TOKEN}x`, `#${TOKEN.slice(0, -1)}`])
      expect(tokenOf(h)).toBeNull();
  });

  it('410 бол хүчингүй; бусад алдаа бол дахин оролдоно; token зөвхөн биед', async () => {
    expect(await openLink(TOKEN, reply(410))).toBeNull();
    await expect(openLink(TOKEN, reply(503))).rejects.toThrow('503');
    const ok = reply(200, seen);
    expect(await openLink(TOKEN, ok)).toEqual(seen);
    expect(ok.mock.calls[0]?.[0]).toBe('/share/open');
    expect(ok.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ token: TOKEN }));
  });

  it('үүсгэх хүсэлт', async () => {
    const link = {
      id: 'l',
      title: 'Ачаа',
      unit: { id: 'u', name: 'Нэг' },
      order: null,
      state: 'active',
      created_by: 'А',
      expires_at: seen.expires_at,
      opened_at: null,
      token: TOKEN,
    };
    const api = reply(201, link);
    expect((await createLink({ unit_id: 'u', title: 'Ачаа', hours: 24 }, api)).token).toBe(TOKEN);
    expect(api.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ unit_id: 'u', title: 'Ачаа', hours: 24 }));
  });

  it('явцын үг, хүрэх цаг, хуучирсан байршил', () => {
    const now = NOW.getTime();
    expect(phaseText(seen, now)).toBe('Замд явж байна');
    expect(phaseText({ ...seen, phase: 'live', moving: false }, now)).toBe('Зогсож байна');
    expect(phaseText({ ...seen, phase: 'live', position: null }, now)).toBe('Байршил хараахан ирээгүй байна');
    expect(phaseText({ ...seen, phase: 'live' }, now + 11 * 60_000)).toBe('Сүүлд мэдэгдсэн байршил');
    const tz = 'Asia/Ulaanbaatar';
    expect(etaText(seen, NOW, tz)).toBeNull();
    const at = '2026-12-31T08:20:00Z';
    expect(etaText({ ...seen, eta: { at, range: null } }, NOW, tz)).toBe('Хүрэх цаг: ойролцоогоор 16:20');
    const range = { from: '2026-12-31T08:00:00Z', to: '2026-12-31T09:00:00Z' };
    expect(etaText({ ...seen, eta: { at, range } }, NOW, tz)).toBe('Хүрэх цаг: 16:00 – 17:00');
    expect(isStale(seen, NOW.getTime())).toBe(false);
    expect(isStale(seen, NOW.getTime() + 10 * 60_000)).toBe(true);
    expect(isStale({ ...seen, position: null }, NOW.getTime())).toBe(false);
  });
});
