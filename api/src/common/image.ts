/** Хүлээн авах зургийн төрөл. SVG, HTML зэрэг скрипт агуулж болохыг оруулахгүй. */
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff]);

/** Төрлийг эхний байтаар тогтооно: клиентийн `Content-Type`-д итгэхгүй. Танигдахгүй бол `null`. */
export function sniffImage(b: Buffer): ImageType | null {
  if (b.subarray(0, 3).equals(JPEG)) return 'image/jpeg';
  if (b.subarray(0, 8).equals(PNG)) return 'image/png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** Машины баримтын хавсралт: зураг эсвэл PDF. */
export const PDF_TYPE = 'application/pdf';
export type DocumentType = ImageType | typeof PDF_TYPE;
export const MAX_PDF_BYTES = 10 * 1024 * 1024;

export const sniffDocument = (b: Buffer): DocumentType | null =>
  b.toString('latin1', 0, 5) === '%PDF-' ? PDF_TYPE : sniffImage(b);
