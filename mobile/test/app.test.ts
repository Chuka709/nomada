import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/capabilities', () => ({ capabilities: { apiBase: '/m/api' } }));
import { ApiError, failureOf, getProfile, giveConsent } from '@/api';
import { CONSENT_VERSION } from '@/consent';
import { clock, dayOffset, dayTitle, windowText } from '@/dates';
import { pinProblem } from '@/pin';

const api = (path: string): string =>
  readFileSync(new URL(`../../api/src/driver-app/${path}`, import.meta.url), 'utf8');

describe('PIN', () => {
  it.each(['12345', '48291a', '000000', '123456', '654321', '121212', '123123', '991122'])('%s татгалзана', (p) => {
    expect(pinProblem(p, '99112233')).not.toBeNull();
  });
  it('энгийн PIN болно', () => {
    expect(pinProblem('482917', '99112233')).toBeNull();
  });
  it('API-ийн дүрэмтэй ижил', () => {
    const rules = (s: string) =>
      s.slice(s.indexOf('const step ='), s.indexOf('return null;', s.indexOf('const step =')));
    const own = readFileSync(new URL('../src/pin.ts', import.meta.url), 'utf8');
    // Аппынх нь `t(…)`-д ороосон.
    expect(rules(own).replace(/\bt\(('[^']*')\)/g, '$1')).toBe(rules(api('invite.ts')));
  });
});

it('танилцуулгын хувилбар API-тай ижил', () => {
  expect(api('my.controller.ts')).toContain(`CONSENT_VERSION = '${CONSENT_VERSION}'`);
});

it('өдөр байгууллагын цагийн бүсээр', () => {
  const now = new Date('2026-12-23T17:00:00Z');
  expect(dayTitle(now, 'Asia/Ulaanbaatar')).toBe('Пүрэв, 12-р сарын 24');
  expect(dayTitle(now, 'UTC')).toBe('Лхагва, 12-р сарын 23');
});

it('сүлжээгүй хоносон жагсаалтын өдөр', () => {
  const now = Date.parse('2026-12-23T17:30:00Z'); // Ховдод 24-ний 00:30
  expect(dayOffset('2026-12-23', now, 'Asia/Hovd')).toBe(-1);
  expect(dayOffset('2026-12-24', now, 'Asia/Hovd')).toBe(0);
  expect(dayOffset('2026-12-24', now, 'UTC')).toBe(1);
});

it('цаг, цонх', () => {
  expect(clock('2026-12-23T00:05:00Z', 'Asia/Hovd')).toBe('07:05');
  expect(clock('2026-12-22T17:00:00Z', 'Asia/Hovd')).toBe('00:00');
  expect(windowText('2026-12-23T01:00:00Z', '2026-12-23T04:00:00Z', 'Asia/Ulaanbaatar')).toBe('09:00–12:00');
  expect(windowText(null, '2026-12-23T04:00:00Z', 'Asia/Ulaanbaatar')).toBe('12:00 хүртэл');
  expect(windowText(null, null, 'UTC')).toBeNull();
});

describe('API алдаа', () => {
  it.each([
    [401, 'signed_out'],
    [402, 'blocked'],
    [403, 'blocked'],
    [410, 'gone'],
    [400, 'rejected'],
    [429, 'server'],
    [503, 'server'],
  ])('%i → %s', (status, kind) => {
    expect(failureOf(status, null).kind).toBe(kind);
  });
  it('серверийн тайлбарыг харуулна', () => {
    expect(failureOf(400, { detail: 'Дараалсан тоо' }).message).toBe('Дараалсан тоо');
    expect(failureOf(503, { detail: 'дотоод' }).message).not.toContain('дотоод');
  });
  it('сүлжээгүй, буруу хариу, хоосон 204', async () => {
    const f = vi.spyOn(globalThis, 'fetch');
    f.mockRejectedValueOnce(new TypeError('network'));
    await expect(getProfile()).rejects.toMatchObject({ kind: 'offline' });
    f.mockResolvedValueOnce(new Response('<html>', { status: 200 }));
    await expect(getProfile()).rejects.toBeInstanceOf(ApiError);
    f.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(giveConsent('x')).resolves.toBeNull();
    f.mockRestore();
  });
});
