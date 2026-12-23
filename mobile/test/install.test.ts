import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';

const disk = vi.hoisted(() => new Map<string, unknown>());
vi.mock('@/capabilities', () => ({
  capabilities: {
    apiBase: '/m/api',
    installApiBase: '/m/install/api',
    newId: () => crypto.randomUUID(),
    exclusive: (_: string, run: () => Promise<void>) => run(),
    store: {
      get: (k: string) => Promise.resolve(disk.get(k)),
      set: (k: string, v: unknown) => {
        disk.set(k, v);
        return Promise.resolve();
      },
      remove: (ks: string[]) => {
        for (const k of ks) disk.delete(k);
        return Promise.resolve();
      },
      keys: (p: string) => Promise.resolve([...disk.keys()].filter((k) => k.startsWith(p))),
    },
  },
}));
import { acceptJob, type Checks, listJobs } from '@/install/api';
import { checkRows, waitedMin } from '@/install/checks';
import { CONSENT_VERSION } from '@/install/consent';
import { addPhoto, flushPhotos, listPending } from '@/install/photos';
import { checkSerial, imeiFrom, spaced, validImei } from '@/install/serial';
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

it('өөрийн хаягаар дуудна, хүчингүй нэвтрэлтийг тайлбарлана', async () => {
  const f = vi.spyOn(globalThis, 'fetch');
  f.mockResolvedValueOnce(Response.json({ data: [] }));
  await expect(listJobs()).resolves.toEqual([]);
  expect(f.mock.calls[0]?.[0]).toBe('/m/install/api/install/jobs');
  f.mockResolvedValueOnce(Response.json({ detail: 'x' }, { status: 403 }));
  await expect(acceptJob('t')).rejects.toThrow('PIN шинэчлэгдсэн');
  f.mockRestore();
});

it('service worker өгөгдөл, нэвтрэлтийг хоёр горимд хоёуланд нь алгасна', () => {
  const sw = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  const re = new RegExp(/if \(\/(.+)\/\.test\(url\.pathname\)\) return;/.exec(sw)?.[1] ?? 'x^');
  for (const p of ['/m/api/my/x', '/m/auth/login', '/m/install/api/install/jobs', '/m/install/auth/login'])
    expect(p).toMatch(re);
  for (const p of ['/m/home', '/m/install/jobs', '/m/install/start']) expect(p).not.toMatch(re);
});

it('IMEI: шалгах цифр, шошгоны бичвэрээс олох', () => {
  expect(validImei('490154203237518')).toBe(true);
  expect(validImei('490154203237581')).toBe(false);
  expect(imeiFrom('IMEI:490154203237518;SN:1234567890')).toBe('490154203237518');
  // ICCID, буруу цифртэй, хоёр өөр IMEI.
  expect(imeiFrom('8997612345678901234')).toBeNull();
  expect(imeiFrom('490154203237581')).toBeNull();
  expect(imeiFrom('490154203237518 356938035643809')).toBeNull();
  expect(checkSerial('490154203237518')).toBeNull();
  expect(checkSerial('9170123456')).toBeNull();
  expect(checkSerial('490154203237581')).toHaveProperty('doubt');
  expect(checkSerial('49015420323751')).toHaveProperty('doubt');
  expect(checkSerial('ab')).toHaveProperty('error');
  expect(spaced('490154203237518')).toBe('4901\u00a05420\u00a03237\u00a0518');
});

it('шалгалтын бичвэр: дараагийн алхмыг хэлнэ, «муу» гэхгүй', () => {
  const c: Checks = {
    since: '2026-12-23T04:00:00Z',
    checked_at: '2026-12-23T04:03:30Z',
    connection: { status: 'ok', messages: 4, last_at: null },
    gps: { status: 'ok', satellites: null },
    ignition: { status: 'waiting', seen_on: true, seen_off: false },
    power: { status: 'not_sent', volts: null },
    complete: false,
  };
  const text = (x: Checks) => checkRows(x).map((r) => r.text);
  expect(text(c)[1]).toBe('Байршил тогтлоо');
  expect(text(c)[2]).toContain('унтраана уу');
  expect(text(c)[3]).toBe('Энэ төхөөрөмж илгээдэггүй');
  expect(text({ ...c, power: { status: 'ok', volts: 28 } })[3]).toBe('28.0 В');
  expect(waitedMin(c)).toBe(3);
});

it('зураг: сүлжээ тасарвал үлдэнэ, татгалзсан нь бусдыг хаахгүй, шалтгаантай үлдэнэ', async () => {
  const f = vi.spyOn(globalThis, 'fetch');
  const image = new Blob(['x'], { type: 'image/jpeg' });
  await addPhoto('j', 'u', 'placement', image);
  await addPhoto('closed', 'u', 'wiring', image);
  f.mockRejectedValue(new TypeError('offline'));
  await flushPhotos();
  expect(await listPending()).toHaveLength(2);
  expect(f).toHaveBeenCalledTimes(1);
  f.mockImplementation((url) =>
    Promise.resolve(
      typeof url === 'string' && url.includes('/closed/')
        ? Response.json({ code: 'not_found' }, { status: 404 })
        : new Response(null, { status: 204 }),
    ),
  );
  await flushPhotos();
  const left = await listPending();
  expect(left.map((p) => [p.job, p.problem])).toEqual([['closed', 'Ажил хаагдсан эсвэл өөр хүнийх']]);
  f.mockRestore();
});
