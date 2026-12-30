// Бүлгийн бөмбөлгийн зураг: дотор нь гадаргуу өнгө, хүрээ нь төлөв бүрийн машины харьцааг харуулах цагираг.
// Харьцааг 12 хэсэгт бөөрөнхийлдөг тул зургийн тоо хязгаартай — `styleimagemissing`-ээр хэрэгтэй үед нь л зурна.
import type { Map as MlMap } from 'maplibre-gl';

const PREFIX = 'cluster-ring:';
export const RING_SLOTS = 12;
/** Бөмбөлгийн диаметр (px): < 10, 10–99, 100+ машин. */
export const CLUSTER_SIZES = [30, 38, 46] as const;
const RATIO = 2;
const RING = 4;

/** Цагирагийн хэсгүүд, дарааллаараа; үлдсэн нь холболтгүй. */
export const RING_STATUSES = ['moving', 'idle', 'stopped', 'no_gps'] as const;
type RingStatus = (typeof RING_STATUSES)[number];

export type RingColors = Record<RingStatus | 'offline' | 'surface', string>;
export type RingSpec = Record<RingStatus, number> & { size: number };

/** `cluster-ring:<RING_STATUSES бүрийн хэсэг>:<хэмжээний шат>` — 12 хэсгээс, үлдсэн нь холболтгүй. */
export function parseRingId(id: string): RingSpec | null {
  if (!id.startsWith(PREFIX)) return null;
  const parts = id.slice(PREFIX.length).split(':').map(Number);
  const [moving, idle, stopped, noGps, size] = parts;
  if (parts.length !== RING_STATUSES.length + 1 || !parts.every((n) => Number.isInteger(n) && n >= 0)) return null;
  if (moving === undefined || idle === undefined || stopped === undefined || noGps === undefined) return null;
  if (size === undefined || size >= CLUSTER_SIZES.length || Math.max(moving, idle, stopped, noGps) > RING_SLOTS)
    return null;
  // Бөөрөнхийлөлтөөс болж нийлбэр 12-оос хэтэрч болно — хамгийн олон хэсэгтэйгээс нь хасна.
  const spec: RingSpec = { moving, idle, stopped, no_gps: noGps, size };
  let over = moving + idle + stopped + noGps - RING_SLOTS;
  for (; over > 0; over -= 1) {
    const most = RING_STATUSES.reduce((a, b) => (spec[b] > spec[a] ? b : a));
    spec[most] -= 1;
  }
  return spec;
}

/** Feature-ийн property-гоос зургийн ID гаргах MapLibre expression (clusterProperties: RING_STATUSES). */
export function ringImageExpression(): unknown[] {
  const slots = (prop: string): unknown[] => [
    'to-string',
    ['round', ['*', RING_SLOTS, ['/', ['get', prop], ['get', 'point_count']]]],
  ];
  return [
    'concat',
    PREFIX,
    ...RING_STATUSES.flatMap((s) => [slots(s), ':']),
    ['step', ['get', 'point_count'], '0', 10, '1', 100, '2'],
  ];
}

function draw(spec: RingSpec, c: RingColors): ImageData | null {
  const d = CLUSTER_SIZES[spec.size];
  if (d === undefined) return null;
  const px = d * RATIO;
  const canvas = document.createElement('canvas');
  canvas.width = px;
  canvas.height = px;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.scale(RATIO, RATIO);
  const r = d / 2;
  ctx.fillStyle = c.surface;
  ctx.beginPath();
  ctx.arc(r, r, r - 0.5, 0, Math.PI * 2);
  ctx.fill();
  const segs: [number, string][] = RING_STATUSES.map((s) => [spec[s], c[s]]);
  segs.push([RING_SLOTS - RING_STATUSES.reduce((n, s) => n + spec[s], 0), c.offline]);
  ctx.lineWidth = RING;
  let start = -Math.PI / 2;
  for (const [n, color] of segs) {
    if (n <= 0) continue;
    const end = start + (n / RING_SLOTS) * Math.PI * 2;
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.arc(r, r, r - RING / 2 - 0.5, start, end);
    ctx.stroke();
    start = end;
  }
  return ctx.getImageData(0, 0, px, px);
}

/** Дутуу бөмбөлгийн зургийг зурж нэмнэ (`onAdded` — icon-image.ts-тэй ижил). Буцаах функц нь сонсохоо болино. */
export function attachClusterImages(map: MlMap, colors: RingColors, onAdded?: () => void): () => void {
  const onMissing = (e: { id: string }): void => {
    const spec = parseRingId(e.id);
    if (!spec || map.hasImage(e.id)) return;
    const img = draw(spec, colors);
    if (img) {
      map.addImage(e.id, img, { pixelRatio: RATIO });
      onAdded?.();
    }
  };
  map.on('styleimagemissing', onMissing);
  return () => {
    map.off('styleimagemissing', onMissing);
  };
}
