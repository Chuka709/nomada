// Геозоны геометр: зурагдах хэлбэр (тойрог, замын хүрээ), хэмжээ, өөрөө огтлолцол. Цэвэр функцүүд — газрын зураггүй.
import { t } from '@/i18n/t';
import { distance as shown, distanceUnit, feetText, inMiles } from '@/ui/units';
import type { Geofence, Geometry, Kind } from './geofence-api';

export type LngLat = [number, number];

export interface Shape {
  kind: Kind;
  /** Олон өнцөгтийн оройнууд (хаалтын цэггүй), замын цэгүүд, эсвэл тойргийн төв (нэг цэг). */
  points: LngLat[];
  radius: number;
  width: number;
}

const R = 6_371_008.8;
const RAD = Math.PI / 180;
const M_PER_DEG = R * RAD;

export function distance(a: LngLat, b: LngLat): number {
  const s =
    Math.sin(((b[1] - a[1]) * RAD) / 2) ** 2 +
    Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(((b[0] - a[0]) * RAD) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

const offset = (p: LngLat, east: number, north: number): LngLat => [
  p[0] + east / (M_PER_DEG * Math.cos(p[1] * RAD)),
  p[1] + north / M_PER_DEG,
];

/** Төвөөс зүүн тийш `radius` метрийн цэг — радиусыг чирэх бариул. */
export const radiusHandle = (center: LngLat, radius: number): LngLat => offset(center, radius, 0);

export function circleRing(center: LngLat, radius: number, steps = 48): LngLat[] {
  const ring: LngLat[] = [];
  for (let i = 0; i < steps; i += 1) {
    const a = (i / steps) * 2 * Math.PI;
    ring.push(offset(center, radius * Math.cos(a), radius * Math.sin(a)));
  }
  ring.push(ring[0] as LngLat);
  return ring;
}

/** Замын хүрээ: тэнхлэгээс хоёр тийш `width / 2`, төгсгөл нь бөөрөнхий. Огцом эргэлтэд үзүүрийг хязгаарлана. */
export function corridorRing(points: readonly LngLat[], width: number): LngLat[] {
  const pts = points.filter((p, i) => i === 0 || distance(points[i - 1] as LngLat, p) > 0.01);
  const h = width / 2;
  const first = pts[0];
  if (!first) return [];
  if (pts.length === 1) return circleRing(first, h);
  // Хэсэг бүрийн чиглэл (метрээр, нэгж вектор).
  const dir = pts.slice(1).map((b, i): [number, number] => {
    const a = pts[i] as LngLat;
    const x = (b[0] - a[0]) * Math.cos(((a[1] + b[1]) / 2) * RAD);
    const y = b[1] - a[1];
    const l = Math.hypot(x, y);
    return [x / l, y / l];
  });
  const left: LngLat[] = [];
  const right: LngLat[] = [];
  pts.forEach((p, i) => {
    const d1 = dir[Math.max(0, i - 1)] as [number, number];
    const d2 = dir[Math.min(dir.length - 1, i)] as [number, number];
    let nx = -(d1[1] + d2[1]);
    let ny = d1[0] + d2[0];
    const l = Math.hypot(nx, ny);
    // Буцаж эргэсэн (180°) — өмнөх хэсгийн нормалаар.
    [nx, ny] = l < 1e-6 ? [-d1[1], d1[0]] : [nx / l, ny / l];
    const k = h / Math.max(0.5, nx * -d1[1] + ny * d1[0]);
    left.push(offset(p, nx * k, ny * k));
    right.push(offset(p, -nx * k, -ny * k));
  });
  const cap = (p: LngLat, d: [number, number]): LngLat[] => {
    // `d` чиглэлийн зүүнээс баруун тал руу хагас тойрог.
    const start = Math.atan2(d[0], -d[1]);
    return Array.from({ length: 7 }, (_, i) => {
      const a = start - ((i + 1) / 8) * Math.PI;
      return offset(p, h * Math.cos(a), h * Math.sin(a));
    });
  };
  const end = dir[dir.length - 1] as [number, number];
  const begin = dir[0] as [number, number];
  const ring = [
    ...left,
    ...cap(pts[pts.length - 1] as LngLat, end),
    ...right.reverse(),
    ...cap(first, [-begin[0], -begin[1]]),
  ];
  ring.push(ring[0] as LngLat);
  return ring;
}

/** Бөмбөрцөг дээрх талбай (м²). */
export function ringArea(points: readonly LngLat[]): number {
  let sum = 0;
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length] as LngLat;
    sum += (b[0] - a[0]) * RAD * (2 + Math.sin(a[1] * RAD) + Math.sin(b[1] * RAD));
  });
  return Math.abs((sum * R * R) / 2);
}

export function pathLength(points: readonly LngLat[], closed: boolean): number {
  let sum = 0;
  for (let i = 1; i < points.length; i += 1) sum += distance(points[i - 1] as LngLat, points[i] as LngLat);
  if (closed && points.length > 2) sum += distance(points[points.length - 1] as LngLat, points[0] as LngLat);
  return sum;
}

const cross = (a: LngLat, b: LngLat, c: LngLat): number =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const within = (a: LngLat, b: LngLat, p: LngLat): boolean =>
  Math.min(a[0], b[0]) <= p[0] &&
  p[0] <= Math.max(a[0], b[0]) &&
  Math.min(a[1], b[1]) <= p[1] &&
  p[1] <= Math.max(a[1], b[1]);

function segmentsTouch(a: LngLat, b: LngLat, c: LngLat, d: LngLat): boolean {
  const d1 = Math.sign(cross(a, b, c));
  const d2 = Math.sign(cross(a, b, d));
  const d3 = Math.sign(cross(c, d, a));
  const d4 = Math.sign(cross(c, d, b));
  if (d1 !== d2 && d3 !== d4) return true;
  return (
    (d1 === 0 && within(a, b, c)) ||
    (d2 === 0 && within(a, b, d)) ||
    (d3 === 0 && within(c, d, a)) ||
    (d4 === 0 && within(c, d, b))
  );
}

/** Хаалттай хүрээний хөрш бус хоёр ирмэг огтлолцсон эсэх (сервер PostGIS-ээр эцэслэн шалгана). */
export function selfIntersects(points: readonly LngLat[]): boolean {
  const n = points.length;
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue;
      if (
        segmentsTouch(
          points[i] as LngLat,
          points[(i + 1) % n] as LngLat,
          points[j] as LngLat,
          points[(j + 1) % n] as LngLat,
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

/** Зурагдах олон өнцөгт; зураг дутуу (жишээ нь 2 цэгтэй олон өнцөгт) бол `null`. */
export function shapeRing(s: Shape): LngLat[] | null {
  const first = s.points[0];
  if (!first) return null;
  if (s.kind === 'circle') return circleRing(first, s.radius);
  if (s.kind === 'corridor') return s.points.length < 2 ? null : corridorRing(s.points, s.width);
  return s.points.length < 3 ? null : [...s.points, first];
}

/** Геозоны бүх зурагдах хүрээ (MultiPolygon, нүхтэй олон өнцөгт хэвээр). */
export function drawable(g: Geofence): GeoJSON.Polygon | GeoJSON.MultiPolygon {
  const geo = g.geometry;
  switch (geo.type) {
    case 'Polygon':
    case 'MultiPolygon':
      return geo;
    case 'Point':
      return { type: 'Polygon', coordinates: [circleRing(geo.coordinates, g.radius_m ?? 1)] };
    case 'LineString':
      return { type: 'Polygon', coordinates: [corridorRing(geo.coordinates, g.width_m ?? 1)] };
  }
}

export type Bounds = [LngLat, LngLat];
export function boundsOf(points: readonly LngLat[]): Bounds | null {
  if (points.length === 0) return null;
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    if (x < w) w = x;
    if (x > e) e = x;
    if (y < s) s = y;
    if (y > n) n = y;
  }
  return [
    [w, s],
    [e, n],
  ];
}
export function geofenceBounds(g: Geofence): Bounds | null {
  const d = drawable(g);
  return boundsOf((d.type === 'Polygon' ? d.coordinates.flat() : d.coordinates.flat(2)) as LngLat[]);
}

export const DEFAULT_RADIUS = 200;
export const DEFAULT_WIDTH = 100;

/** Засварлагчид нээх хэлбэр. Нүхтэй эсвэл олон хэсэгтэй олон өнцөгтийг зураг дээр засахгүй → `null`. */
export function toShape(g: Geofence): Shape | null {
  const base = { kind: g.kind, radius: g.radius_m ?? DEFAULT_RADIUS, width: g.width_m ?? DEFAULT_WIDTH };
  const geo = g.geometry;
  switch (geo.type) {
    case 'Point':
      return { ...base, points: [geo.coordinates] };
    case 'LineString':
      return { ...base, points: geo.coordinates };
    case 'Polygon':
      return geo.coordinates.length === 1 ? { ...base, points: (geo.coordinates[0] as LngLat[]).slice(0, -1) } : null;
    case 'MultiPolygon':
      return null;
  }
}

export function toGeometry(s: Shape): Geometry {
  const first = s.points[0];
  if (!first) throw new Error(t('хоосон хэлбэр'));
  if (s.kind === 'circle') return { type: 'Point', coordinates: first };
  if (s.kind === 'corridor') return { type: 'LineString', coordinates: s.points };
  return { type: 'Polygon', coordinates: [[...s.points, first]] };
}

const group = (n: string): string => n.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
const M2_IN_ACRE = 4046.8564224;
const FEET2_IN_M2 = 10.7639;
export function formatArea(m2: number): string {
  if (inMiles()) {
    const acres = m2 / M2_IN_ACRE;
    if (acres >= 640) return t('{0} миль²', (acres / 640).toFixed(acres >= 64_000 ? 0 : 2));
    return acres >= 1 ? t('{0} акр', acres.toFixed(1)) : t('{0} фут²', group((m2 * FEET2_IN_M2).toFixed(0)));
  }
  if (m2 >= 1e6) return t('{0} км²', (m2 / 1e6).toFixed(m2 >= 1e8 ? 0 : 2));
  if (m2 >= 1e4) return t('{0} га', (m2 / 1e4).toFixed(1));
  return t('{0} м²', group(m2.toFixed(0)));
}
export function formatLength(m: number): string {
  if (m < 1000 && !inMiles()) return t('{0} м', m.toFixed(0));
  return feetText(m) ?? `${shown(m / 1000).toFixed(m >= 1e5 ? 0 : 2)} ${distanceUnit()}`;
}
