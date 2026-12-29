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

/** Чатын файл: PDF, эсвэл макрогүй Word, Excel. */
const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const OFFICE_TYPES = [DOCX_TYPE, XLSX_TYPE] as const;
export type FileType = typeof PDF_TYPE | (typeof OFFICE_TYPES)[number];
export const FILE_EXTENSION: Record<FileType, string> = { [PDF_TYPE]: '.pdf', [DOCX_TYPE]: '.docx', [XLSX_TYPE]: '.xlsx' };
export const MAX_FILE_BYTES = MAX_PDF_BYTES;

export function sniffFile(b: Buffer): FileType | null {
  if (b.toString('latin1', 0, 5) === '%PDF-') return PDF_TYPE;
  // Office файл нь zip: доторх файлуудын нэр шахагддаггүй.
  if (b.toString('latin1', 0, 4) !== 'PK\x03\x04' || b.includes('vbaProject.bin')) return null;
  if (b.includes('word/document.xml')) return DOCX_TYPE;
  return b.includes('xl/workbook.xml') ? XLSX_TYPE : null;
}
