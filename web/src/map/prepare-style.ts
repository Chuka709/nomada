// style/mongolia.json дахь харьцангуй замуудыг (tiles/…, style/data/…, glyphs) tile серверийн бүтэн хаяг
// болгоно. Эх: суурь газрын зургийн багц (web/prepareStyle.ts); вэб ба мобайл ижил логиктой.
import type { StyleSpecification } from 'maplibre-gl';

const isAbsolute = (u: string): boolean => /^[a-z][a-z0-9+.-]*:\/\//i.test(u);
const stripDot = (u: string): string => u.replace(/^\.?\//, '');

/**
 * @param style  style/mongolia.json-ийн агуулга (өөрчлөгдөхгүй — хуулбар буцаана)
 * @param base   газрын зургийн хавтсын хаяг, жишээ нь `http://localhost:8082/`
 * @param opts.localGlyphs  false биш бол фонтыг `base/glyphs/`-ээс (интернэтгүй ажиллана)
 */
export function prepareStyle(
  style: StyleSpecification,
  base: string,
  opts: { localGlyphs?: boolean } = {},
): StyleSpecification {
  const b = base.endsWith('/') ? base : `${base}/`;
  const s = structuredClone(style);

  for (const src of Object.values(s.sources) as Record<string, unknown>[]) {
    const { url, data } = src;
    if (typeof url === 'string' && url.startsWith('pmtiles://')) {
      const rest = url.slice('pmtiles://'.length);
      if (!isAbsolute(rest)) src['url'] = `pmtiles://${b}${stripDot(rest)}`;
    }
    if (src['type'] === 'geojson' && typeof data === 'string' && !isAbsolute(data)) {
      src['data'] = b + stripDot(data);
    }
  }
  if (opts.localGlyphs !== false) s.glyphs = `${b}glyphs/{fontstack}/{range}.pbf`;
  if (typeof s.sprite === 'string' && !isAbsolute(s.sprite)) s.sprite = b + stripDot(s.sprite);
  return s;
}
