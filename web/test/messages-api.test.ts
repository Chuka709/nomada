import { describe, expect, it, vi } from 'vitest';
import {
  csvCell,
  csvName,
  exportCsv,
  filterParams,
  formatParam,
  loadMessages,
  type Message,
  parseRange,
} from '@/messages/messages-api';
import { AuthRequiredError } from '@/units/load-states';

const range = { from: new Date('2026-12-10T00:00:00Z'), to: new Date('2026-12-11T00:00:00Z') };
const msg = (i: number, params: Message['params'], position = true): Message => ({
  packet_id: '019b0000-0000-7000-8000-000000000000',
  record_index: i,
  device_time: new Date(range.from.getTime() + i * 60_000).toISOString(),
  server_time: new Date(range.from.getTime() + i * 60_000 + 2000).toISOString(),
  protocol: 'wialon',
  position: position
    ? {
        lat: 47.9,
        lon: 106.9,
        altitude_m: null,
        speed_kmh: 60.5,
        course_deg: 90,
        satellites: 9,
        hdop: 0.8,
        valid: true,
      }
    : null,
  quality: 'OK',
  ignition: null,
  late: true,
  network: {
    registered: true,
    operator: { code: '42888', name: 'Unitel' },
    generation: '2g',
    signal_percent: 80,
  },
  params,
});
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('exportCsv', () => {
  it('бүх хуудсыг нэг толгойтой, байхгүй параметр хоосон нүд', async () => {
    const urls: URL[] = [];
    const fetchFn = vi.fn((u: string) => {
      const url = new URL(u, 'http://x');
      urls.push(url);
      if (url.pathname.endsWith('/exports')) return Promise.resolve(new Response(null, { status: 204 }));
      if (url.pathname.endsWith('/params')) {
        return Promise.resolve(
          json({ data: ['pwr_ext', 'tag'].map((name) => ({ name, count: 1 })), truncated: false }),
        );
      }
      return Promise.resolve(
        url.searchParams.get('after')
          ? json({ data: [msg(1, { tag: '=HYPERLINK("x")' }, false)], next_cursor: null })
          : json({ data: [msg(0, { pwr_ext: 3.8810000000000002 })], next_cursor: 'c1' }),
      );
    });
    const seen: number[] = [];
    const r = await exportCsv('u1', range, {
      fetchFn: fetchFn as unknown as typeof fetch,
      onProgress: (n) => seen.push(n),
    });
    const lines = r.parts.join('').split('\r\n');
    expect(lines[0]?.startsWith('\uFEFFЦаг,')).toBe(true);
    expect(lines[0]?.endsWith(',Протокол,pwr_ext,tag')).toBe(true);
    expect(lines[1]).toMatch(/,47\.9,106\.9,,60\.5,90,9,0\.8,1,OK,,1,1,Unitel,2G,80,wialon,3\.881,$/);
    expect(lines[2]).toMatch(/Z,,,,,,,,,OK,,1,1,Unitel,2G,80,wialon,,"'=HYPERLINK\(""x""\)"$/);
    expect(new Set(lines.slice(0, 2).map((l) => l.replace(/"[^"]*"/g, 'x').split(',').length)).size).toBe(1);
    expect([r.rows, r.rowsTruncated, seen]).toEqual([2, false, [1, 2]]);
    expect(urls.at(-1)?.searchParams.get('order')).toBe('asc');
    expect(urls[0]?.pathname).toBe('/api/v1/units/u1/messages/exports');
    expect(fetchFn.mock.calls[0]).toMatchObject([
      expect.anything(),
      { method: 'POST', body: JSON.stringify({ from: range.from.toISOString(), to: range.to.toISOString() }) },
    ]);
  });

  it('дээд хязгаарт хүрвэл зогсож, тасарснаа хэлнэ', async () => {
    const fetchFn = vi.fn((u: string) =>
      Promise.resolve(
        u.endsWith('/exports')
          ? new Response(null, { status: 204 })
          : u.includes('/params')
            ? json({ data: [], truncated: true })
            : json({ data: [msg(0, {})], next_cursor: 'c' }),
      ),
    );
    const r = await exportCsv('u1', range, { fetchFn: fetchFn as unknown as typeof fetch, maxRows: 1 });
    expect(r).toMatchObject({ rows: 1, rowsTruncated: true, paramsTruncated: true });
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it('бүртгэж чадаагүй бол өгөгдөл татахгүй', async () => {
    const fetchFn = vi.fn(() => Promise.resolve(json({}, 500)));
    await expect(exportCsv('u1', range, { fetchFn: fetchFn as unknown as typeof fetch })).rejects.toThrow('500');
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe('loadMessages', () => {
  const call = (res: Response) =>
    loadMessages('u1', range, 'desc', null, { fetchFn: (() => Promise.resolve(res)) as unknown as typeof fetch });
  it('401 → нэвтрэх, 404/503 ойлгомжтой мэдээлэл, буруу хэлбэр алдаа', async () => {
    await expect(call(json({}, 401))).rejects.toBeInstanceOf(AuthRequiredError);
    await expect(call(json({}, 404))).rejects.toThrow('олдсонгүй');
    await expect(call(json({}, 503))).rejects.toThrow('түр ажиллахгүй');
    await expect(call(json({ data: [{}], next_cursor: null }))).rejects.toThrow('хэлбэр буруу');
  });
  it('429, 422 → API-ийн тайлбар; тайлбаргүй бол ерөнхий мэдээлэл', async () => {
    await expect(call(json({ detail: 'Түр дууслаа' }, 429))).rejects.toThrow('Түр дууслаа');
    await expect(call(json({ detail: 'Хугацааг богиносгоно уу' }, 422))).rejects.toThrow('богиносгоно');
    await expect(call(json({}, 429))).rejects.toThrow('HTTP 429');
  });
});

describe('туслах', () => {
  it('csvCell: томьёо болох текстийг хамгаална, сөрөг тоог хэвээр', () => {
    expect(['=1+1', '-5', '-5+A1', '@x', 'a,b', -5, null].map(csvCell)).toEqual([
      "'=1+1",
      '-5',
      "'-5+A1",
      "'@x",
      '"a,b"',
      '-5',
      '',
    ]);
  });
  it('formatParam, filterParams', () => {
    expect([formatParam(3.8810000000000002), formatParam(352098110100011), formatParam('9007199254740993')]).toEqual([
      '3.881',
      '352098110100011',
      '9007199254740993',
    ]);
    const p = { io_239: 1, io_24: 0, pwr_ext: 12 };
    expect(filterParams(p, '').map(([k]) => k)).toEqual(['io_24', 'io_239', 'pwr_ext']);
    expect(filterParams(p, 'PWR, 239').map(([k]) => k)).toEqual(['io_239', 'pwr_ext']);
  });
  it('parseRange: хоосон, урвуу, 31 хоногоос урт', () => {
    expect(parseRange('', '2026-12-10T00:00')).toMatch('оруулна уу');
    expect(parseRange('2026-12-11T00:00', '2026-12-10T00:00')).toMatch('хойш');
    expect(parseRange('2026-10-01T00:00', '2026-12-10T00:00')).toMatch('31');
    expect(parseRange('2026-12-09T00:00', '2026-12-10T00:00')).toHaveProperty('from');
  });
  it('csvName: файлын нэрэнд хориотой тэмдэгтгүй', () => {
    expect(csvName('6929 УАК/А:1', range)).toMatch(/^6929 УАК-А-1_2026-12-1\d_\d{4}_2026-12-1\d_\d{4}\.csv$/);
  });
});
