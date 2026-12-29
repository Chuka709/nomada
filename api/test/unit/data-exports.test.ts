// Өгөгдлийн багц (M09): ZIP угсрах (ZIP64-тэй), CSV, KML, хавтасны нэр, уншилтын хэсэг.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { constants, deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { DATASETS, dataHead, dataLine, fileSafe, folderNames, placemark } from '../../src/data-exports/datasets';
import { slices } from '../../src/data-exports/exporter';
import { nextCrc, planZip, type ZipFile } from '../../src/data-exports/zip-stream';
import { Zone } from '../../src/reports/zone';

const store = new Map<string, Buffer>();
/** Хэсэг хэсгээр шахсан файл: exporter-той ижил. */
function member(name: string, chunks: string[]): ZipFile {
  const f = { name, crc: 0, size: 0, packed: 0, parts: [] as string[] };
  [...chunks, null].forEach((c, i) => {
    const raw = Buffer.from(c ?? '');
    const b = deflateRawSync(raw, { finishFlush: c === null ? constants.Z_FINISH : constants.Z_SYNC_FLUSH });
    f.crc = nextCrc(raw, f.crc);
    f.size += raw.length;
    f.packed += b.length;
    store.set(`${name}-${String(i)}`, b);
    f.parts.push(`${name}-${String(i)}`);
  });
  return f;
}
async function build(files: ZipFile[], max32?: number): Promise<Buffer> {
  const zip = planZip(files, Date.UTC(2026, 11, 29, 14, 30), max32);
  const out: Buffer[] = [];
  for await (const b of zip.stream((k) => Promise.resolve(store.get(k) ?? Buffer.alloc(0)))) out.push(b);
  const all = Buffer.concat(out);
  expect(all.length).toBe(zip.length);
  return all;
}
/** Бие даасан уншигч (Python): бүтэц, CRC, агуулга. */
function read(zip: Buffer): Record<string, string> {
  const dir = mkdtempSync(join(tmpdir(), 'zip-'));
  try {
    writeFileSync(join(dir, 'a.zip'), zip);
    const code =
      'import sys,json,zipfile\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(json.dumps({i.filename:[z.read(i).decode(),list(i.date_time)] for i in z.infolist()}))';
    const got = JSON.parse(execFileSync('python3', ['-c', code, join(dir, 'a.zip')], { timeout: 20_000, maxBuffer: 32 * 1024 * 1024 }).toString()) as Record<string, [string, number[]]>;
    expect([...new Set(Object.values(got).map(([, date]) => date.join()))]).toEqual(['2026,12,29,14,30,0']);
    return Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v[0]]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('ZIP', () => {
  const files = [member('Уншина уу.txt', ['сайн ', 'байна', ' уу']), member('Байршлын түүх/1234 УБА/2026-12.csv', ['a,b\r\n'.repeat(5000)]), member('хоосон.csv', [])];
  const want = { 'Уншина уу.txt': 'сайн байна уу', 'Байршлын түүх/1234 УБА/2026-12.csv': 'a,b\r\n'.repeat(5000), 'хоосон.csv': '' };
  it('энгийн', async () => {
    expect(read(await build(files))).toEqual(want);
  });
  it('ZIP64: хэмжээ, байрлал, төгсгөлийн бүртгэл', async () => {
    expect(read(await build(files, 20))).toEqual(want);
    expect(read(await build(files, 100))).toEqual(want);
  });
  it('65535-аас олон файл', async () => {
    const one = member('x', ['1']);
    const got = read(await build(Array.from({ length: 65_540 }, (_, i) => ({ ...one, name: `x${String(i)}` }))));
    expect(Object.keys(got)).toHaveLength(65_540);
  });
  it('хэсэг дутуу бол эвдэрсэн архив өгөхгүй', async () => {
    const zip = planZip([{ ...member('d', ['1']), packed: 999 }], Date.UTC(2026, 11, 29));
    await expect(async () => {
      for await (const b of zip.stream((k) => Promise.resolve(store.get(k) ?? Buffer.alloc(0)))) expect(b).toBeDefined();
    }).rejects.toThrow('дутуу');
  });
});

describe('CSV, KML', () => {
  const zone = new Zone('Asia/Hovd');
  const columns = DATASETS.find((d) => d.key === 'units')?.columns ?? [];
  it('цаг байгууллагынхаар, код монголоор, томьёо ажиллахгүй', () => {
    const cols = columns.filter((c) => ['name', 'type', 'year', 'custom_fields', 'created_at', 'deleted_at', 'groups'].includes(c.key));
    expect(dataHead(cols)).toBe('\uFEFFНэр,Төрөл,Он,Бүлэг,Нэмэлт талбар,Бүртгэсэн,Устгасан\r\n');
    const row = { name: '=cmd("x")', type: 'truck', year: 2019, groups: 'А, Б', custom_fields: { өнгө: 'улаан' }, created_at: '2026-12-29T01:02:03.5+00:00', deleted_at: null };
    expect(dataLine(row, cols, zone)).toBe(`"'=cmd(""x"")",Ачааны,2019,"А, Б","{""өнгө"":""улаан""}",2026-12-29 08:02:03,\r\n`);
    expect(dataLine({ name: 'x', type: 'шинэ', custom_fields: {} }, cols, zone)).toBe('x,шинэ,,,,,\r\n');
  });
  it('геозон', () => {
    const p = placemark({ name: 'Агуулах <1> & 2', color: '#112233', description: null, width_m: 30, kml: '<Point/>' });
    expect(p).toContain('<name>Агуулах &lt;1&gt; &amp; 2</name><description>Замын өргөн: 30 м</description>');
    expect(p).toContain('<color>ff332211</color>');
    expect(p).toContain('<Point/></Placemark>');
  });
  it('хавтасны нэр: замаас гарахгүй, давхардахгүй', () => {
    expect(fileSafe('../../etc/passwd')).toBe('_.._etc_passwd');
    expect(fileSafe(' .. ')).toBe('Нэргүй');
    const n = folderNames([{ id: 'aaaaaaaa-1', name: '12/34' }, { id: 'bbbbbbbb-2', name: '12:34' }, { id: 'cccccccc-3', name: 'УБА' }]);
    expect([...n.values()]).toEqual(['12_34 (aaaaaaaa)', '12_34 (bbbbbbbb)', 'УБА']);
  });
});

it('уншилтын хэсэг: сар дамжихгүй, хязгаараас хэтрэхгүй', () => {
  const d = (day: string, n: number) => ({ day, n });
  expect([...slices([d('2026-11-29', 40), d('2026-11-30', 60), d('2026-12-01', 10), d('2026-12-05', 80), d('2026-12-06', 20), d('2026-12-07', 500)], 100)]).toEqual([
    ['2026-11', [['2026-11-29', '2026-11-30']]],
    ['2026-12', [['2026-12-01', '2026-12-05'], ['2026-12-06', '2026-12-06'], ['2026-12-07', '2026-12-07']]],
  ]);
});
