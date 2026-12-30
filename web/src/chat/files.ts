// Чатаар илгээх зургаас бусад файл. Төрлийг өргөтгөлөөр: Office суугаагүй компьютерт хөтөч төрлийг мэддэггүй. Агуулгыг сервер шалгана.
import { t } from '@/i18n/t';
import { GeofencesError } from '@/geofences/geofence-api';

const TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};
const MAX_BYTES = 10 * 1024 * 1024;
export const IMAGES = 'image/jpeg,image/png,image/webp';
export const ACCEPT = `${IMAGES},.pdf,.docx,.xlsx`;
export const extension = (name: string): string => /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';

export function toDocument(f: File): File {
  const type = TYPES[extension(f.name)];
  if (!type) throw new GeofencesError(t('«{0}»: зураг, PDF, Word (.docx), Excel (.xlsx) файл илгээнэ', f.name), 0);
  if (f.size === 0) throw new GeofencesError(t('«{0}»: хоосон файл', f.name), 0);
  if (f.size > MAX_BYTES) throw new GeofencesError(t('«{0}»: 10 MB-аас ихгүй файл илгээнэ', f.name), 0);
  return new File([f], f.name, { type });
}
export const sizeText = (bytes: number): string =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${String(Math.max(1, Math.round(bytes / 1024)))} KB`;
