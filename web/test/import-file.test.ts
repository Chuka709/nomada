// @vitest-environment jsdom
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  chunks,
  decodeText,
  ImportError,
  parseGeoJson,
  parseKml,
  readImportFile,
  simplify,
  unzipKml,
} from '../src/geofences/import-file';

const kml = (body: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>${body}</Document></kml>`;
const RING = '106.9,47.9,0 106.91,47.9,0 106.91,47.91,0 106.9,47.9,0';
const poly = (ring: string): string =>
  `<Polygon><outerBoundaryIs><LinearRing><coordinates>${ring}</coordinates></LinearRing></outerBoundaryIs></Polygon>`;

/** Нэг файлтай zip (тестэд хангалттай). */
function zip(name: string, text: string, method: 0 | 8): Uint8Array<ArrayBuffer> {
  const raw = Buffer.from(text, 'utf8');
  const data = method === 8 ? deflateRawSync(raw) : raw;
  const n = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(method, 8);
  local.writeUInt16LE(n.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(method, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(raw.length, 24);
  central.writeUInt16LE(n.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(30 + n.length + data.length, 16);
  return new Uint8Array(Buffer.concat([local, n, data, central, n, end]));
}

describe('KML', () => {
  it('талбай, шугам, цэг; нэр, HTML тайлбар, StyleMap-ийн өнгө', () => {
    const r = parseKml(
      kml(`
      <Style id="s"><PolyStyle><color>7f0c59e8</color></PolyStyle></Style>
      <StyleMap id="m"><Pair><key>normal</key><styleUrl>#s</styleUrl></Pair></StyleMap>
      <Folder><Placemark><name> Агуулах </name><styleUrl>#m</styleUrl>
        <description><![CDATA[<b>Хаалга</b> 2<br>Харуултай]]></description>${poly(RING)}</Placemark></Folder>
      <Placemark><name>Зам</name><LineString><coordinates>106.9, 47.9, 0
        107, 48, 0</coordinates></LineString></Placemark>
      <Placemark><name>Цэг</name><phoneNumber>7700</phoneNumber><Point><coordinates>106.9,47.9</coordinates></Point></Placemark>`),
    );
    expect(r.skipped).toEqual([]);
    expect(r.items.map((i) => [i.name, i.kind])).toEqual([
      ['Агуулах', 'polygon'],
      ['Зам', 'corridor'],
      ['Цэг', 'circle'],
    ]);
    expect(r.items[0]).toMatchObject({ color: '#e8590c', description: 'Хаалга 2\nХаруултай' });
    expect(r.items[1]?.geometry).toEqual({
      type: 'LineString',
      coordinates: [
        [106.9, 47.9],
        [107, 48],
      ],
    });
    expect(r.items[2]).toMatchObject({ phone: '7700', radius_m: null, geometry: { coordinates: [106.9, 47.9] } });
  });

  it('MultiGeometry: талбайнууд нэг геозон, бусад нь тусдаа; нүхийг хадгална', () => {
    const hole = `<innerBoundaryIs><LinearRing><coordinates>${RING}</coordinates></LinearRing></innerBoundaryIs></Polygon>`;
    const r = parseKml(
      kml(`<Placemark><name>М</name><MultiGeometry>${poly(RING)}${poly(RING).replace('</Polygon>', hole)}
        <Point><coordinates>106,47</coordinates></Point></MultiGeometry></Placemark>`),
    );
    expect(r.items.map((i) => [i.name, i.geometry.type])).toEqual([
      ['М 1', 'MultiPolygon'],
      ['М 2', 'Point'],
    ]);
    expect(r.items[0]?.geometry).toMatchObject({ coordinates: [{ length: 1 }, { length: 2 }] });
  });

  it('буруу объектыг шалтгаантай алгасаж бусдыг уншина; гэмтсэн XML → ImportError', () => {
    const r = parseKml(
      kml(`<Placemark><name>UTM</name><Point><coordinates>641000,5307000</coordinates></Point></Placemark>
        <Placemark><name>Хоосон</name></Placemark>
        <Placemark><name>2 цэг</name>${poly('106,47 107,47 106,47')}</Placemark>
        <Placemark><Point><coordinates>106,47</coordinates></Point></Placemark>`),
    );
    expect(r.skipped.map((s) => s.name)).toEqual(['UTM', 'Хоосон', '2 цэг']);
    expect(r.items.map((i) => i.name)).toEqual(['Нэргүй 4']);
    expect(() => parseKml('<kml><Document>')).toThrow(ImportError);
  });
});

describe('GeoJSON', () => {
  it('FeatureCollection: манай экспортын талбарууд, өндөр (3D), нээлттэй хүрээг хаана', () => {
    const r = parseGeoJson(
      JSON.stringify({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { name: 'Т', radius_m: 250, color: '#E8590C', external_id: 'K-1' },
            geometry: { type: 'Point', coordinates: [106.9, 47.9, 1300] },
          },
          {
            type: 'Feature',
            properties: { title: 'П', fill: '#abc' },
            geometry: {
              type: 'Polygon',
              coordinates: [
                [
                  [106, 47],
                  [106.1, 47],
                  [106.1, 47.1],
                ],
              ],
            },
          },
          { type: 'Feature', properties: null, geometry: null },
        ],
      }),
    );
    expect(r.items[0]).toMatchObject({ name: 'Т', radius_m: 250, color: '#e8590c', external_id: 'K-1' });
    expect(r.items[0]?.geometry).toEqual({ type: 'Point', coordinates: [106.9, 47.9] });
    expect(r.items[1]).toMatchObject({ name: 'П', color: '#aabbcc' });
    expect((r.items[1]?.geometry.coordinates as number[][][])[0]).toHaveLength(4);
    expect(r.skipped).toHaveLength(1);
  });

  it('дан геометр, MultiLineString хэсэгчлэгдэнэ; гэмтсэн JSON → ImportError', () => {
    const line = [
      [106, 47],
      [107, 48],
    ];
    expect(parseGeoJson(JSON.stringify({ type: 'MultiLineString', coordinates: [line, line] })).items).toHaveLength(2);
    expect(() => parseGeoJson('{')).toThrow(ImportError);
  });

  it('1000-аас олон цэгийг хялбарчилна, хэлбэр хадгалагдана', () => {
    const coordinates = Array.from({ length: 5000 }, (_, i) => [100 + i / 5000, 47 + Math.sin(i / 200) / 10]);
    const [c] = parseGeoJson(JSON.stringify({ type: 'LineString', coordinates })).items;
    const out = c?.geometry.coordinates as [number, number][];
    expect(out.length).toBeLessThanOrEqual(1000);
    expect(out.length).toBeGreaterThan(50);
    expect(c?.simplifiedFrom).toBe(5000);
    expect([out[0], out.at(-1)]).toEqual([coordinates[0], coordinates.at(-1)?.map((n) => Math.round(n * 1e7) / 1e7)]);
    expect(
      simplify(
        [
          [0, 0],
          [1, 0],
          [2, 0],
        ],
        1e-6,
      ),
    ).toEqual([
      [0, 0],
      [2, 0],
    ]);
  });
});

describe('файл', () => {
  it('KMZ: шахсан ба шахаагүй; гэмтсэн zip → ImportError', async () => {
    const text = kml(`<Placemark><name>Z</name><Point><coordinates>106,47</coordinates></Point></Placemark>`);
    for (const m of [0, 8] as const) {
      expect(decodeText(await unzipKml(zip('files/doc.kml', text, m)))).toBe(text);
    }
    const broken = zip('doc.kml', text, 8).slice(0, 60);
    await expect(unzipKml(broken)).rejects.toThrow(ImportError);
    await expect(unzipKml(zip('a.png', 'x', 0))).rejects.toThrow('KML файл алга');
  });

  it('кодчилол: BOM, windows-1251; төрлийг агуулгаар таньна', async () => {
    expect(decodeText(new Uint8Array([...Buffer.from('<?xml encoding="windows-1251"?>'), 0xc0, 0xe3]))).toContain('Аг');
    const of = (text: string) =>
      ({
        size: text.length,
        arrayBuffer: () => Promise.resolve(new TextEncoder().encode(text).buffer),
      }) as unknown as Blob;
    expect((await readImportFile(of('\uFEFF{"type":"Point","coordinates":[106,47]}'))).items).toHaveLength(1);
    await expect(readImportFile(of('name,lat,lon'))).rejects.toThrow('KML, KMZ эсвэл GeoJSON');
  });

  it('багцлах: 200 мөр, 200 KB-аас ихгүй, дараалал хэвээр', () => {
    expect(chunks(Array.from({ length: 450 }, (_, i) => ({ i }))).map((c) => c.length)).toEqual([200, 200, 50]);
    const big = chunks(Array.from({ length: 5 }, () => 'x'.repeat(90 * 1024)));
    expect(big).toEqual([[0, 1], [2, 3], [4]]);
  });
});
