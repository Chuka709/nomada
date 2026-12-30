// KML, KMZ, GeoJSON файлыг геозон/цэгийн нэрс болгож уншина. Хөтөч дээр ажиллана: файл сервер рүү явахгүй,
// зөвхөн хэрэглэгчийн баталсан мөрүүд `…/batch`-аар очно.
import { t as tr } from '@/i18n/t';
import { type Geometry, type Kind, MAX_RADIUS, MAX_VERTICES, MAX_WIDTH } from './geofence-api';
import { openZip, ZipError } from '@/ui/zip';
import type { LngLat } from './geometry';

export const MAX_FILE_BYTES = 20 * 1024 * 1024;

export interface Candidate {
  name: string;
  kind: Kind;
  geometry: Geometry;
  /** Файлд заасан бол; үгүй бол импортын анхдагч утга. */
  radius_m: number | null;
  width_m: number | null;
  color: string | null;
  description: string | null;
  external_id: string | null;
  address: string | null;
  phone: string | null;
  /** Хялбарчлахаас өмнөх цэгийн тоо; өөрчлөөгүй бол `null`. */
  simplifiedFrom: number | null;
}
export interface Parsed {
  items: Candidate[];
  /** Уншиж чадаагүй объектууд, шалтгаантай. */
  skipped: { name: string; reason: string }[];
}

/** Хэрэглэгчид шууд харуулах тайлбартай. */
export class ImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImportError';
  }
}

type Props = Partial<Record<string, unknown>>;
type RawGeometry =
  { type: 'Point'; at: LngLat } | { type: 'Line'; points: LngLat[] } | { type: 'Polygon'; polygons: LngLat[][][] };

// ---------------------------------------------------------------- нийтлэг

const clean = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const s = String(v).trim().slice(0, max).trim();
  return s === '' ? null : s;
};
const HEX = /^#[0-9a-f]{6}$/i;
const hexColor = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (HEX.test(s)) return s.toLowerCase();
  const m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(s);
  return m ? `#${m[1] ?? ''}${m[1] ?? ''}${m[2] ?? ''}${m[2] ?? ''}${m[3] ?? ''}${m[3] ?? ''}`.toLowerCase() : null;
};
const size = (v: unknown, max: number): number | null => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= max ? n : null;
};

const round = (n: number): number => Math.round(n * 1e7) / 1e7;
const samePoint = (a: LngLat | undefined, b: LngLat | undefined): boolean =>
  a !== undefined && b !== undefined && a[0] === b[0] && a[1] === b[1];

/** WGS84 биш (жишээ нь UTM метрээр) эсвэл тоо биш цэг байвал `null`. Дараалсан ижил цэгийг нийлүүлнэ. */
function toPath(raw: readonly (readonly number[])[]): LngLat[] | null {
  const out: LngLat[] = [];
  for (const p of raw) {
    const [x, y] = p;
    if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (Math.abs(x) > 180 || Math.abs(y) > 90) return null;
    const q: LngLat = [round(x), round(y)];
    if (!samePoint(out.at(-1), q)) out.push(q);
  }
  return out;
}
const closeRing = (r: LngLat[]): LngLat[] => (r[0] && !samePoint(r[0], r.at(-1)) ? [...r, r[0]] : r);

/** Douglas–Peucker (давталтаар, stack хэтрэхгүй). `tolerance` — градусаар, уртрагийг өргөрөгт засна. */
export function simplify(points: readonly LngLat[], tolerance: number): LngLat[] {
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const kx = Math.cos(((points[0]?.[1] ?? 0) * Math.PI) / 180);
  const stack: [number, number][] = [[0, points.length - 1]];
  for (let top = stack.pop(); top; top = stack.pop()) {
    const [from, to] = top;
    const a = points[from] as LngLat;
    const b = points[to] as LngLat;
    const [dx, dy] = [(b[0] - a[0]) * kx, b[1] - a[1]];
    const len = dx * dx + dy * dy;
    let [far, at] = [0, -1];
    for (let i = from + 1; i < to; i += 1) {
      const p = points[i] as LngLat;
      const [px, py] = [(p[0] - a[0]) * kx, p[1] - a[1]];
      const t = len === 0 ? 0 : Math.max(0, Math.min(1, (px * dx + py * dy) / len));
      const d = (px - t * dx) ** 2 + (py - t * dy) ** 2;
      if (d > far) [far, at] = [d, i];
    }
    if (at >= 0 && far > tolerance * tolerance) {
      keep[at] = 1;
      stack.push([from, at], [at, to]);
    }
  }
  return points.filter((_, i) => keep[i] === 1);
}

const total = (paths: readonly (readonly LngLat[])[]): number => paths.reduce((n, p) => n + p.length, 0);

/** Бүх замын цэгийг `MAX_VERTICES`-д багтаана: зөрүүг ~1 м-ээс эхэлж шаардлагатай хэмжээнд хүртэл өсгөнө. */
function fit(paths: LngLat[][], minimum: number): LngLat[][] | null {
  if (total(paths) <= MAX_VERTICES) return paths;
  for (let tol = 1e-5; tol < 1; tol *= 1.6) {
    const next = paths.map((p) => {
      const s = simplify(p, tol);
      return s.length >= minimum ? s : p;
    });
    if (total(next) <= MAX_VERTICES) return next;
  }
  return null;
}

function add(out: Parsed, name: string | null, g: RawGeometry | null, props: Props): void {
  const label = name ?? tr('Нэргүй {0}', String(out.items.length + out.skipped.length + 1));
  const skip = (reason: string): void => {
    out.skipped.push({ name: label, reason });
  };
  if (!g) {
    skip(tr('Координат буруу эсвэл WGS84 биш'));
    return;
  }
  const base = {
    name: label,
    color: hexColor(props.color ?? props.fill ?? props.stroke ?? props['marker-color']),
    description: clean(props.description, 2000),
    external_id: clean(props.external_id, 128),
    address: clean(props.address, 500),
    phone: clean(props.phone, 64),
    radius_m: null,
    width_m: null,
    simplifiedFrom: null,
  };
  if (g.type === 'Point') {
    const geometry: Geometry = { type: 'Point', coordinates: g.at };
    out.items.push({ ...base, kind: 'circle', geometry, radius_m: size(props.radius_m, MAX_RADIUS) });
    return;
  }
  if (g.type === 'Line') {
    if (g.points.length < 2) {
      skip(tr('Шугам 2-оос цөөн цэгтэй'));
      return;
    }
    const [line] = fit([g.points], 2) ?? [];
    if (!line) {
      skip(tr('Хэт олон цэгтэй'));
      return;
    }
    out.items.push({
      ...base,
      kind: 'corridor',
      geometry: { type: 'LineString', coordinates: line },
      width_m: size(props.width_m, MAX_WIDTH),
      simplifiedFrom: line.length < g.points.length ? g.points.length : null,
    });
    return;
  }
  const polygons = g.polygons
    .map((rings) => rings.map(closeRing))
    // Гадна хүрээ нь эвдэрсэн хэсгийг хасна; эвдэрсэн нүхийг л хасаж бусдыг үлдээнэ.
    .filter((rings) => (rings[0]?.length ?? 0) >= 4)
    .map((rings) => rings.filter((r) => r.length >= 4));
  if (polygons.length === 0) {
    skip(tr('Талбай 3-аас цөөн өөр цэгтэй'));
    return;
  }
  const before = total(polygons.flat());
  const rings = fit(polygons.flat(), 4);
  if (!rings) {
    skip(tr('Хэт олон цэгтэй'));
    return;
  }
  let i = 0;
  const coordinates = polygons.map((p) => p.map(() => rings[i++] as LngLat[]));
  out.items.push({
    ...base,
    kind: 'polygon',
    geometry:
      coordinates.length === 1
        ? { type: 'Polygon', coordinates: coordinates[0] as LngLat[][] }
        : { type: 'MultiPolygon', coordinates },
    simplifiedFrom: total(rings) < before ? before : null,
  });
}

// ---------------------------------------------------------------- GeoJSON

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isPos = (v: unknown): v is number[] => Array.isArray(v) && typeof v[0] === 'number';
const pathOf = (v: unknown): LngLat[] | null => (Array.isArray(v) && v.every(isPos) ? toPath(v) : null);
const polygonOf = (v: unknown): LngLat[][] | null => {
  if (!Array.isArray(v)) return null;
  const rings = v.map(pathOf);
  return rings.every((r) => r !== null) ? rings : null;
};

/** `null` — координат буруу; `[]` — геометргүй. */
function geoJsonGeometries(g: unknown): (RawGeometry | null)[] {
  if (!isObj(g)) return [];
  const c = g.coordinates;
  const list = Array.isArray(c) ? (c as unknown[]) : [];
  const point = (v: unknown): RawGeometry | null => {
    const at = pathOf([v])?.[0];
    return at ? { type: 'Point', at } : null;
  };
  const line = (v: unknown): RawGeometry | null => {
    const points = pathOf(v);
    return points && { type: 'Line', points };
  };
  switch (g.type) {
    case 'Point':
      return [point(c)];
    case 'MultiPoint':
      return list.map(point);
    case 'LineString':
      return [line(c)];
    case 'MultiLineString':
      return list.map(line);
    case 'Polygon': {
      const p = polygonOf(c);
      return [p && { type: 'Polygon', polygons: [p] }];
    }
    case 'MultiPolygon': {
      const ps = list.map(polygonOf);
      return [ps.every((p) => p !== null) ? { type: 'Polygon', polygons: ps } : null];
    }
    case 'GeometryCollection':
      return Array.isArray(g.geometries) ? g.geometries.flatMap(geoJsonGeometries) : [];
    default:
      return [];
  }
}

// i18n-raw: файлын талбарын нэр, хэлнээс хамаарахгүй
const NAME_KEYS = ['name', 'Name', 'NAME', 'title', 'Title', 'нэр', 'Нэр'];

function addAll(out: Parsed, name: string | null, list: (RawGeometry | null)[], props: Props): void {
  if (list.length === 0)
    out.skipped.push({ name: name ?? tr('Нэргүй'), reason: tr('Байршилгүй эсвэл дэмжихгүй хэлбэр') });
  list.forEach((g, i) => {
    // Нэг объектын олон хэсэг тус тусдаа мөр болно: нэрийг дугаарлаж, кодыг давхардуулахгүй.
    const many = list.length > 1;
    add(out, many && name ? `${name} ${String(i + 1)}` : name, g, many ? { ...props, external_id: null } : props);
  });
}

export function parseGeoJson(text: string): Parsed {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    throw new ImportError(tr('GeoJSON файл гэмтсэн байна'));
  }
  const out: Parsed = { items: [], skipped: [] };
  const features: unknown[] = isObj(root)
    ? root.type === 'FeatureCollection' && Array.isArray(root.features)
      ? root.features
      : [root]
    : [];
  for (const f of features) {
    if (!isObj(f)) continue;
    const isFeature = f.type === 'Feature';
    const props: Props = isFeature && isObj(f.properties) ? f.properties : {};
    const name = NAME_KEYS.map((k) => clean(props[k], 200)).find((n) => n !== null) ?? null;
    addAll(out, name, geoJsonGeometries(isFeature ? f.geometry : f), props);
  }
  return out;
}

// ---------------------------------------------------------------- KML

const kids = (el: Element, name: string): Element[] => [...el.children].filter((c) => c.localName === name);
const kid = (el: Element | undefined, name: string): Element | undefined => el && kids(el, name)[0];
const textOf = (el: Element | undefined): string => el?.textContent.trim() ?? '';

/** KML өнгө `aabbggrr` → `#rrggbb`. Цагаан бол KML-ийн анхдагч (өнгөгүйтэй адил). */
function kmlColor(v: string): string | null {
  const m = /^#?[0-9a-f]{2}([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(v);
  if (!m) return null;
  const hex = `#${m[3] ?? ''}${m[2] ?? ''}${m[1] ?? ''}`.toLowerCase();
  return hex === '#ffffff' ? null : hex;
}
const styleColor = (style: Element | undefined): string | null => {
  for (const k of ['PolyStyle', 'LineStyle', 'IconStyle']) {
    const c = kmlColor(textOf(kid(kid(style, k), 'color')));
    if (c) return c;
  }
  return null;
};

const kmlPath = (el: Element | undefined): LngLat[] | null => {
  const t = textOf(kid(el, 'coordinates'));
  if (t === '') return null;
  // Зарим програм таслалын дараа зай тавьдаг: «106.9, 47.9, 0».
  const tuples = t.replace(/\s*,\s*/g, ',').split(/\s+/);
  return toPath(
    tuples.map((s) =>
      s
        .split(',')
        .slice(0, 2)
        .map((n) => (n === '' ? NaN : Number(n))),
    ),
  );
};

function kmlGeometries(el: Element): (RawGeometry | null)[] {
  const out: (RawGeometry | null)[] = [];
  const polygons: LngLat[][][] = [];
  const visit = (parent: Element): void => {
    for (const c of parent.children) {
      if (c.localName === 'MultiGeometry') visit(c);
      else if (c.localName === 'Point') {
        const at = kmlPath(c)?.[0];
        out.push(at ? { type: 'Point', at } : null);
      } else if (c.localName === 'LineString') {
        const points = kmlPath(c);
        out.push(points && { type: 'Line', points });
      } else if (c.localName === 'LinearRing') {
        const ring = kmlPath(c);
        if (ring) polygons.push([ring]);
        else out.push(null);
      } else if (c.localName === 'Polygon') {
        const rings = [...kids(c, 'outerBoundaryIs'), ...kids(c, 'innerBoundaryIs')].flatMap((b) =>
          kids(b, 'LinearRing').map(kmlPath),
        );
        if (rings.length > 0 && rings.every((r) => r !== null)) polygons.push(rings);
        else out.push(null);
      }
    }
  };
  visit(el);
  if (polygons.length > 0) out.unshift({ type: 'Polygon', polygons });
  return out;
}

export function parseKml(text: string): Parsed {
  const doc = new DOMParser().parseFromString(text, 'text/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) throw new ImportError(tr('KML файл гэмтсэн байна'));
  const styles = new Map<string, Element>();
  for (const name of ['Style', 'StyleMap']) {
    for (const s of doc.getElementsByTagNameNS('*', name)) if (s.id) styles.set(s.id, s);
  }
  const shared = (url: string, depth = 0): string | null => {
    const s = styles.get(url.slice(url.indexOf('#') + 1));
    if (!s || depth > 3) return null;
    if (s.localName === 'Style') return styleColor(s);
    const normal = kids(s, 'Pair').find((p) => textOf(kid(p, 'key')) === 'normal');
    return styleColor(kid(normal, 'Style')) ?? shared(textOf(kid(normal, 'styleUrl')), depth + 1);
  };
  const out: Parsed = { items: [], skipped: [] };
  for (const p of doc.getElementsByTagNameNS('*', 'Placemark')) {
    const html = textOf(kid(p, 'description'));
    // Google Earth тайлбарыг HTML-ээр хадгалдаг: зөвхөн бичвэрийг авна (DOMParser скрипт ажиллуулахгүй).
    const description = html.includes('<')
      ? new DOMParser()
          .parseFromString(html.replace(/<(br|\/p|\/tr|\/div|\/li)\b[^>]*>/gi, '$&\n'), 'text/html')
          .body.textContent.replace(/[ \t]+/g, ' ')
          .replace(/\s*\n\s*/g, '\n')
      : html;
    addAll(out, clean(textOf(kid(p, 'name')), 200), kmlGeometries(p), {
      description,
      color: styleColor(kid(p, 'Style')) ?? shared(textOf(kid(p, 'styleUrl'))),
      address: textOf(kid(p, 'address')),
      phone: textOf(kid(p, 'phoneNumber')),
    });
  }
  return out;
}

// ---------------------------------------------------------------- KMZ (zip)

/** KMZ-ийн үндсэн KML: `doc.kml`, үгүй бол эхний `.kml`. */
export async function unzipKml(file: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  try {
    const zip = openZip(file);
    const names = zip.names.filter((n) => n.toLowerCase().endsWith('.kml'));
    const name = names.find((n) => n.toLowerCase() === 'doc.kml') ?? names[0];
    if (name === undefined) throw new ImportError(tr('KMZ дотор KML файл алга'));
    return await zip.read(name);
  } catch (err) {
    if (err instanceof ImportError) throw err;
    throw new ImportError(
      err instanceof ZipError && err.tooBig ? tr('KMZ доторх файл хэт том') : tr('KMZ файл гэмтсэн байна'),
    );
  }
}

/** UTF-8 (BOM-той ч), UTF-16, эсвэл XML толгойд заасан кодчилол (хуучин програмын windows-1251). */
export function decodeText(bytes: Uint8Array): string {
  const bom =
    bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null;
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 200));
  const label = bom ?? /<\?xml[^>]*encoding=["']([\w-]+)["']/i.exec(head)?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

/** Төрлийг өргөтгөлөөр биш агуулгаар таньна. */
export async function readImportFile(file: Blob): Promise<Parsed> {
  if (file.size > MAX_FILE_BYTES) throw new ImportError(tr('Файл 20 MB-аас том байна'));
  let bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) bytes = await unzipKml(bytes);
  const text = decodeText(bytes)
    .replace(/^\uFEFF/, '')
    .trimStart();
  if (text.startsWith('<')) return parseKml(text);
  if (text.startsWith('{')) return parseGeoJson(text);
  throw new ImportError(tr('KML, KMZ эсвэл GeoJSON файл сонгоно уу'));
}

// ---------------------------------------------------------------- илгээх

/** BFF-ийн хүсэлтийн хязгаар 256 KB, API-ийн багц 200. */
const CHUNK_BYTES = 200 * 1024;
const CHUNK_ITEMS = 200;

export function chunks(bodies: readonly unknown[]): number[][] {
  const enc = new TextEncoder();
  const out: number[][] = [];
  let cur: number[] = [];
  let bytes = 0;
  bodies.forEach((b, i) => {
    const n = enc.encode(JSON.stringify(b)).length + 1;
    if (cur.length > 0 && (cur.length >= CHUNK_ITEMS || bytes + n > CHUNK_BYTES)) {
      out.push(cur);
      [cur, bytes] = [[], 0];
    }
    cur.push(i);
    bytes += n;
  });
  if (cur.length > 0) out.push(cur);
  return out;
}
