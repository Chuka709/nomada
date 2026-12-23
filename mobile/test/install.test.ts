import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';

vi.mock('@/capabilities', () => ({ capabilities: { apiBase: '/m/api', installApiBase: '/m/install/api' } }));
import { acceptJob, listJobs } from '@/install/api';
import { CONSENT_VERSION } from '@/install/consent';
import { deadlineText } from '@/install/text';

it('танилцуулгын хувилбар API-тай ижил', () => {
  const api = readFileSync(new URL('../../api/src/install/install.controller.ts', import.meta.url), 'utf8');
  expect(api).toContain(`INSTALLER_CONSENT_VERSION = '${CONSENT_VERSION}'`);
});

it('сүүлийн өдөр байгууллагын цагаар', () => {
  // Ховдын 12-р сарын 30-ны төгсгөл.
  const job = { expires_at: '2026-12-30T17:00:00Z', timezone: 'Asia/Hovd' };
  expect(deadlineText(job, Date.parse('2026-12-23T05:00:00Z'))).toBe('12-р сарын 30-ыг дуустал');
  expect(deadlineText(job, Date.parse('2026-12-29T05:00:00Z'))).toBe('Маргааш дуусна');
  expect(deadlineText(job, Date.parse('2026-12-29T17:30:00Z'))).toBe('Өнөөдөр дуусна');
});

it('өөрийн хаягаар дуудна, хүчингүй нэвтрэлтийг дахин нэвтрэх гэж хэлнэ', async () => {
  const f = vi.spyOn(globalThis, 'fetch');
  f.mockResolvedValueOnce(Response.json({ data: [] }));
  await expect(listJobs()).resolves.toEqual([]);
  expect(f.mock.calls[0]?.[0]).toBe('/m/install/api/install/jobs');
  f.mockResolvedValueOnce(Response.json({ detail: 'x' }, { status: 403 }));
  await expect(acceptJob('t')).rejects.toThrow('Дахин нэвтэрнэ үү');
  f.mockRestore();
});

it('service worker өгөгдөл, нэвтрэлтийг хоёр горимд хоёуланд нь алгасна', () => {
  const sw = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  const re = new RegExp(/if \(\/(.+)\/\.test\(url\.pathname\)\) return;/.exec(sw)?.[1] ?? 'x^');
  for (const p of ['/m/api/my/x', '/m/auth/login', '/m/install/api/install/jobs', '/m/install/auth/login'])
    expect(p).toMatch(re);
  for (const p of ['/m/home', '/m/install/jobs', '/m/install/start']) expect(p).not.toMatch(re);
});
