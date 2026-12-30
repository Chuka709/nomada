// Чатаар илгээх зургаас бусад файл. Төрлийг өргөтгөлөөр: утас, хөтөч төрлийг мэддэггүй. Агуулгыг сервер шалгана.
import { t } from '@/i18n/t';

const TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};
const MAX_BYTES = 10 * 1024 * 1024;
export const ACCEPT = '.pdf,.docx,.xlsx';
export const extension = (name: string): string => /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';

/** `Error.message` хэрэглэгчид харагдана. */
export function toDocument(f: File): File {
  const type = TYPES[extension(f.name)];
  if (!type) throw new Error(t('«{0}»: PDF, Word (.docx), Excel (.xlsx) файл илгээнэ', f.name));
  if (f.size === 0) throw new Error(t('«{0}»: хоосон файл', f.name));
  if (f.size > MAX_BYTES) throw new Error(t('«{0}»: 10 MB-аас ихгүй файл илгээнэ', f.name));
  return new File([f], f.name, { type });
}
export const sizeText = (bytes: number): string =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${String(Math.max(1, Math.round(bytes / 1024)))} KB`;
