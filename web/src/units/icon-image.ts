// Дизайн системийн icon-ыг MapLibre-ийн зураг болгоно (symbol layer). Зураг бүрийг `styleimagemissing`-ээр
// хэрэгтэй үед нь л зурна — 41 icon × 2 бэх өнгө, бүгдийг урьдчилан ачаалахгүй.
import type { Map as MlMap } from 'maplibre-gl';
import { isUnitIconKey, UNIT_ICONS } from '@/ui/unit-visuals';

const PREFIX = 'unit-icon:';
/** Логик хэмжээ (px) ба нягтрал — 2× дэлгэцэнд бүдэг харагдахгүй. */
const SIZE = 16;
const RATIO = 2;

/** Feature-ийн `img` property: `unit-icon:<түлхүүр>:<бэх hex #-гүй>`. */
export function iconImageId(icon: string, ink: string): string {
  return `${PREFIX}${isUnitIconKey(icon) ? icon : 'pin'}:${ink.replace('#', '')}`;
}

export function parseIconImageId(id: string): { icon: string; ink: string } | null {
  if (!id.startsWith(PREFIX)) return null;
  const [icon, ink] = id.slice(PREFIX.length).split(':');
  if (!icon || !ink || !isUnitIconKey(icon) || !/^[0-9a-f]{6}$/i.test(ink)) return null;
  return { icon, ink: `#${ink}` };
}

function draw(icon: string, ink: string): ImageData | null {
  if (!isUnitIconKey(icon)) return null;
  const px = SIZE * RATIO;
  const canvas = document.createElement('canvas');
  canvas.width = px;
  canvas.height = px;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  // Tabler: 24×24 viewBox, stroke 1.75 (UnitIcon-той ижил).
  ctx.scale(px / 24, px / 24);
  ctx.strokeStyle = ink;
  ctx.lineWidth = 1.75;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // Каталогийн бүх node нь `path` (ui.test.ts шалгана).
  for (const [, attrs] of UNIT_ICONS[icon].nodes) ctx.stroke(new Path2D(attrs.d));
  return ctx.getImageData(0, 0, px, px);
}

/**
 * Дутуу icon-ыг зурж нэмнэ. `onAdded` — зураг нэмэгдсэний дараа: MapLibre тэр tile-ийг зураггүйгээр байрлуулчихсан
 * байж болох тул дуудагч source-оо дахин setData хийнэ. Буцаах функц нь сонсохоо болино.
 */
export function attachIconImages(map: MlMap, onAdded?: () => void): () => void {
  const onMissing = (e: { id: string }): void => {
    const parsed = parseIconImageId(e.id);
    if (!parsed || map.hasImage(e.id)) return;
    const img = draw(parsed.icon, parsed.ink);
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
