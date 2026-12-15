import type { StyleSpecification } from 'maplibre-gl';
import { describe, expect, it } from 'vitest';
import { loadMapStyle, MapStyleError } from '@/map/load-style';
import { prepareStyle } from '@/map/prepare-style';

const BASE = 'http://localhost:8082/';
const style = (): StyleSpecification => ({
  version: 8,
  sources: {
    base: { type: 'vector', url: 'pmtiles://tiles/mongolia.pmtiles' },
    abs: { type: 'vector', url: 'pmtiles://https://cdn.example/x.pmtiles' },
    relief: { type: 'raster-dem', url: 'pmtiles://./tiles/relief.pmtiles' },
    aimag: { type: 'geojson', data: 'style/data/aimag.geojson' },
  },
  glyphs: 'https://fonts.example/{fontstack}/{range}.pbf',
  sprite: './style/sprite',
  layers: [],
});

describe('prepareStyle', () => {
  it('харьцангуй замыг tile серверийн хаяг болгоно, бүтэн хаягт хүрэхгүй', () => {
    const s = prepareStyle(style(), 'http://localhost:8082');
    expect(s.sources['base']).toMatchObject({ url: 'pmtiles://http://localhost:8082/tiles/mongolia.pmtiles' });
    expect(s.sources['abs']).toMatchObject({ url: 'pmtiles://https://cdn.example/x.pmtiles' });
    expect(s.sources['relief']).toMatchObject({ url: 'pmtiles://http://localhost:8082/tiles/relief.pmtiles' });
    expect(s.sources['aimag']).toMatchObject({ data: 'http://localhost:8082/style/data/aimag.geojson' });
    expect(s.glyphs).toBe('http://localhost:8082/glyphs/{fontstack}/{range}.pbf');
    expect(s.sprite).toBe('http://localhost:8082/style/sprite');
  });

  it('эх хэв маягийг өөрчлөхгүй; localGlyphs=false бол фонтын хаяг хэвээр', () => {
    const src = style();
    const s = prepareStyle(src, BASE, { localGlyphs: false });
    expect(src.sources['base']).toMatchObject({ url: 'pmtiles://tiles/mongolia.pmtiles' });
    expect(s.glyphs).toBe('https://fonts.example/{fontstack}/{range}.pbf');
  });
});

const respond =
  (body: string, status = 200): typeof fetch =>
  () =>
    Promise.resolve(new Response(body, { status, headers: { 'content-type': 'application/json' } }));

describe('loadMapStyle', () => {
  it('зөв хэв маяг → бэлдсэн хэв маяг', async () => {
    const s = await loadMapStyle(BASE, respond(JSON.stringify(style())));
    expect(s.glyphs).toBe(`${BASE}glyphs/{fontstack}/{range}.pbf`);
  });

  it('HTTP алдаа, JSON биш, хэлбэр буруу → ойлгомжтой алдаа', async () => {
    await expect(loadMapStyle(BASE, respond('<html>404</html>', 404))).rejects.toThrow(/HTTP 404/);
    await expect(loadMapStyle(BASE, respond('<html>'))).rejects.toThrow(/JSON биш/);
    await expect(loadMapStyle(BASE, respond('{"version":7,"sources":{},"layers":[]}'))).rejects.toBeInstanceOf(
      MapStyleError,
    );
  });

  it('сервер хариу өгөхгүй бол timeout-оор', async () => {
    const hang: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason as Error);
        });
      });
    const started = Date.now();
    await expect(loadMapStyle(BASE, hang, 50)).rejects.toThrow(/хариу өгсөнгүй/);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
