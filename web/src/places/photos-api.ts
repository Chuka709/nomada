// Цэг, машины зураг (`/v1/places/{id}/photos`, `/v1/units/{id}/photos`). Илгээхийн өмнө багасгаж JPEG болгоно: гар утасны сүлжээнд хурдан,
// EXIF (авсан байршил, төхөөрөмж) арилна.
import { t } from '@/i18n/t';
import { z } from 'zod';
import { call, GeofencesError, parse } from '@/geofences/geofence-api';

export const Photo = z.object({ id: z.string(), size_bytes: z.number(), created_at: z.string() });
export type Photo = z.infer<typeof Photo>;

export const MAX_PHOTOS = 10;
const MAX_SIDE = 1600;
const QUALITY = 0.82;
/** Удаан сүлжээнд зураг илгээх хугацаа. */
const UPLOAD_TIMEOUT_MS = 60_000;

export interface PhotoOwner {
  kind: 'places' | 'units';
  id: string;
}
const base = (of: PhotoOwner): string => `${of.kind}/${encodeURIComponent(of.id)}/photos`;
export const photoUrl = (of: PhotoOwner, photoId: string): string =>
  `/api/v1/${base(of)}/${encodeURIComponent(photoId)}`;

export async function listPhotos(of: PhotoOwner, fetchFn: typeof fetch = fetch): Promise<Photo[]> {
  return parse(z.object({ data: z.array(Photo) }), await call(base(of), {}, fetchFn)).data;
}
export async function addPhoto(of: PhotoOwner, jpeg: Blob, fetchFn: typeof fetch = fetch): Promise<Photo> {
  const init = { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: jpeg };
  return parse(Photo, await call(base(of), init, fetchFn, UPLOAD_TIMEOUT_MS));
}
export async function deletePhoto(of: PhotoOwner, photoId: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(`${base(of)}/${encodeURIComponent(photoId)}`, { method: 'DELETE' }, fetchFn);
}

/** Урт талыг `max`-д багтаана; жижиг зургийг томруулахгүй. */
export function fitInside(w: number, h: number, max: number = MAX_SIDE): { width: number; height: number } {
  const k = Math.min(1, max / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

/** Файл → багасгасан JPEG. Хөтөч уншиж чадахгүй бол (HEIC, гэмтсэн, зураг биш) ойлгомжтой алдаа. */
export async function shrink(file: File): Promise<Blob> {
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new GeofencesError(t('«{0}» зургийг уншиж чадсангүй. JPEG, PNG эсвэл WebP сонгоно уу', file.name), 0);
  }
  try {
    const canvas = document.createElement('canvas');
    Object.assign(canvas, fitInside(bmp.width, bmp.height));
    const g = canvas.getContext('2d');
    if (!g) throw new GeofencesError(t('Хөтөч зураг боловсруулж чадсангүй'), 0);
    // JPEG тунгалаг байдалгүй: хар дэвсгэр гарахаас сэргийлнэ.
    g.fillStyle = '#fff';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((done) => {
      canvas.toBlob(done, 'image/jpeg', QUALITY);
    });
    if (!blob) throw new GeofencesError(t('Хөтөч зураг боловсруулж чадсангүй'), 0);
    return blob;
  } finally {
    bmp.close();
  }
}
