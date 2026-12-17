// Бүлгийн бөмбөлгийн зураг: дотор нь гадаргуу өнгө, хүрээ нь «явж байна / зогссон / холболтгүй» машины
// харьцааг харуулах 3 өнгийн цагираг. Харьцааг 12 хэсэгт бөөрөнхийлдөг тул зургийн тоо хязгаартай
// (≤ 91 хослол × 3 хэмжээ) — `styleimagemissing`-ээр хэрэгтэй үед нь л зурна.
import type { Map as MlMap } from 'maplibre-gl';

const PREFIX = 'cluster-ring:';
export const RING_SLOTS = 12;
/** Бөмбөлгийн диаметр (px): < 10, 10–99, 100+ машин. */
export const CLUSTER_SIZES = [30, 38, 46] as const;
const RATIO = 2;
const RING = 4;

export interface RingColors {
  moving: string;
  stopped: string;
  offline: string;
  surface: string;
}

/** `cluster-ring:<явж буй хэсэг>:<зогссон хэсэг>:<хэмжээний шат>` — 12 хэсгээс, үлдсэн нь холболтгүй. */
export function parseRingId(id: string): { moving: number; stopped: number; size: number } | null {
  if (!id.startsWith(PREFIX)) return null;
  const parts = id.slice(PREFIX.length).split(':').map(Number);
  const [moving, stopped, size] = parts;
  if (parts.length !== 3 || moving === undefined || stopped === undefined || size === undefined) return null;
  if (![moving, stopped, size].every((n) => Number.isInteger(n) && n >= 0)) return null;
  if (size >= CLUSTER_SIZES.length || moving > RING_SLOTS) return null;
  // Бөөрөнхийлөлтөөс болж нийлбэр 12-оос хэтэрч болно — зогссоныг багасгана.
  return { moving, stopped: Math.min(stopped, RING_SLOTS - moving), size };
}

/** Feature-ийн property-гоос зургийн ID гаргах MapLibre expression (clusterProperties: moving, stopped). */
export function ringImageExpression(): unknown[] {
  const slots = (prop: string): unknown[] => [
    'to-string',
    ['round', ['*', RING_SLOTS, ['/', ['get', prop], ['get', 'point_count']]]],
  ];
  return [
    'concat',
    PREFIX,
    slots('moving'),
    ':',
    slots('stopped'),
    ':',
    ['step', ['get', 'point_count'], '0', 10, '1', 100, '2'],
  ];
}

function draw(spec: { moving: number; stopped: number; size: number }, c: RingColors): ImageData | null {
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
  const segs: [number, string][] = [
    [spec.moving, c.moving],
    [spec.stopped, c.stopped],
    [RING_SLOTS - spec.moving - spec.stopped, c.offline],
  ];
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
