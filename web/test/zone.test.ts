import { describe, expect, it, vi } from 'vitest';
import { fmtTime } from '@/track/format';
import { presetRange } from '@/track/track-api';
import { presetDates } from '@/reports/report-format';
import { backdate, expiryOf } from '@/drivers/driver-form';
import { dayFrom } from '@/installations/job-text';
import { parseRange } from '@/messages/messages-api';
import { loadPreferences } from '@/server/auth-flow';
import type { ServerEnv } from '@/server/env';
import { getPreferences, saveTimezone } from '@/preferences/preferences-api';
import { whenText } from '@/ui/when';
import {
  addDays,
  dateTime,
  inputMs,
  offsetText,
  otherZones,
  parseZones,
  zonedMs,
  zoneCookie,
  zoneLabel,
} from '@/ui/zone';

const [UB, HOVD, NY] = ['Asia/Ulaanbaatar', 'Asia/Hovd', 'America/New_York'];
/** Улаанбаатарт 25-ны 00:30, Ховдод 24-ний 23:30. */
const NIGHT = new Date('2026-12-24T16:30:00Z');

describe('цагийн бүс', () => {
  it('нэг агшин, хоёр бүсэд өөр өдөр', () => {
    expect(dateTime(NIGHT.getTime(), UB)).toBe('2026-12-25 00:30:00');
    expect(dateTime(NIGHT.getTime(), HOVD)).toBe('2026-12-24 23:30:00');
    expect(dateTime(NaN, UB)).toBe('');
  });
  it('цаг → UTC, буцаад ижил; цагийн шилжилттэй бүсэд ч', () => {
    expect(new Date(zonedMs('2026-12-24', '09:30:00', HOVD)).toISOString()).toBe('2026-12-24T02:30:00.000Z');
    for (const day of ['2026-03-08', '2026-03-09', '2026-11-01', '2026-11-02']) {
      expect(dateTime(zonedMs(day, '00:00:00', NY), NY)).toBe(`${day} 00:00:00`);
      expect(dateTime(zonedMs(day, '12:00:00', NY), NY)).toBe(`${day} 12:00:00`);
    }
    expect(inputMs('2026-12-24T09:30', HOVD)).toBe(inputMs('2026-12-24T09:30:00', HOVD));
    expect(inputMs('', HOVD)).toBeNaN();
    expect(inputMs('2026-12-24', HOVD)).toBeNaN();
  });
  it('өдөр нэмэх: сар, жил, өндөр жил дамжина', () => {
    expect([addDays('2026-12-31', 1), addDays('2028-03-01', -1), addDays('2026-01-01', -1)]).toEqual([
      '2027-01-01',
      '2028-02-29',
      '2025-12-31',
    ]);
  });
  it('нэр, зөрүү', () => {
    expect(zoneLabel(HOVD, NIGHT.getTime())).toBe('Ховд (UTC+7)');
    expect(offsetText('Asia/Kolkata', NIGHT.getTime())).toBe('UTC+5:30');
    expect(offsetText('America/St_Johns', NIGHT.getTime())).toBe('UTC−3:30');
    expect(zoneLabel('Mars/Base', NIGHT.getTime())).toBe('Base (Mars/Base)');
    expect(offsetText('UTC', NIGHT.getTime() + 123)).toBe('UTC+0');
    const list = otherZones(NIGHT.getTime());
    expect(list).toContain('Asia/Tokyo');
    expect(list).not.toContain(UB);
  });
  it('cookie: бүтэн, гэмтсэн, танигдахгүй', () => {
    expect(parseZones(zoneCookie({ user: HOVD, tenant: UB }))).toEqual({ user: HOVD, tenant: UB });
    for (const bad of [undefined, '', HOVD, `${HOVD}|`, `Mars/Base|${UB}`]) expect(parseZones(bad)).toBeNull();
  });
});

describe('цаг харуулах газрууд сонгосон бүсээр', () => {
  it('«өнөөдөр», «өчигдөр»', () => {
    const iso = '2026-12-24T15:45:00Z'; // УБ 23:45, Ховд 22:45
    expect(whenText(iso, NIGHT, UB)).toBe('Өчигдөр 23:45');
    expect(whenText(iso, NIGHT, HOVD)).toBe('22:45');
    expect(whenText('2025-12-24T15:45:00Z', NIGHT, HOVD)).toBe('2025-12-24 22:45');
    expect(whenText('2026-12-05T02:18:00Z', NIGHT, UB)).toBe('12-05 10:18');
  });
  it('зам, мессежийн хугацаа', () => {
    expect(presetRange('today', NIGHT, UB).from.toISOString()).toBe('2026-12-24T16:00:00.000Z');
    expect(presetRange('today', NIGHT, HOVD).from.toISOString()).toBe('2026-12-23T17:00:00.000Z');
    expect(presetRange('yesterday', NIGHT, HOVD)).toEqual({
      from: new Date('2026-12-22T17:00:00Z'),
      to: new Date('2026-12-23T17:00:00Z'),
    });
    expect(parseRange('2026-12-24T00:00', '2026-12-24T01:00', HOVD)).toEqual({
      from: new Date('2026-12-23T17:00:00Z'),
      to: new Date('2026-12-23T18:00:00Z'),
    });
    expect(fmtTime(NIGHT.getTime())).toMatch(/^\d\d\/\d\d \d\d:\d\d$/);
  });
  it('тайлангийн өдөр, үнэмлэх, ажлын хугацаа байгууллагын өдрөөр', () => {
    expect(presetDates('yesterday', NIGHT, UB)).toEqual({ from: '2026-12-24', to: '2026-12-24' });
    expect(presetDates('yesterday', NIGHT, HOVD)).toEqual({ from: '2026-12-23', to: '2026-12-23' });
    expect(presetDates('last_month', new Date('2027-01-15T00:00:00Z'), UB)).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
    });
    expect(expiryOf('2026-12-24', NIGHT, UB)?.level).toBe('expired');
    expect(expiryOf('2026-12-24', NIGHT, HOVD)?.text).toBe('Өнөөдөр дуусна');
    expect(dayFrom(NIGHT, 7, UB)).toBe('2027-01-01');
    expect(backdate('2026-12-24T09:30', NIGHT, HOVD)).toEqual({ iso: '2026-12-24T02:30:00.000Z' });
  });
});

describe('тохиргоо унших, хадгалах', () => {
  const p = {
    timezone: HOVD,
    own_timezone: HOVD,
    organization_timezone: UB,
    language: 'en',
    distance_unit: 'mi',
    volume_unit: 'l',
  };
  const env = { API_URL: 'http://api' } as ServerEnv;
  it('API дуудлага', async () => {
    const f = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ preferences: p })));
    expect(await getPreferences(f)).toEqual({ ...p, canChooseLanguage: false });
    const put = vi.fn<typeof fetch>(() => Promise.resolve(Response.json(p)));
    expect(await saveTimezone(null, put)).toEqual(p);
    expect(put.mock.calls[0]?.[0]).toBe('/api/v1/me/preferences');
    expect(put.mock.calls[0]?.[1]).toMatchObject({ method: 'PUT', body: '{"timezone":null}' });
  });
  it('нэвтрэхэд: амжилттай бол бүс, API унасан эсвэл хуучин бол null', async () => {
    const ok = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ preferences: p })));
    expect(await loadPreferences(env, 'token', ok)).toEqual({
      zones: { user: HOVD, tenant: UB },
      language: 'en',
      units: { distance: 'mi', volume: 'l' },
    });
    expect(ok.mock.calls[0]?.[0]).toBe('http://api/v1/me');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const bad of [
      () => Promise.reject(new Error('down')),
      () => Promise.resolve(new Response('', { status: 402 })),
      () => Promise.resolve(Response.json({ modules: [] })),
    ])
      expect(await loadPreferences(env, 'token', bad)).toBeNull();
  });
});
