// Сервер тайлбар өгөөгүй хариуны текст. 5xx-ийн тайлбарыг API нуудаг тул хэрэглэгчид код биш, юу хийхийг хэлнэ.
import { t } from '@/i18n/t';

export const httpText = (status: number): string =>
  status >= 500 ? t('Алдаа гарлаа. Дахин оролдоно уу') : `HTTP ${String(status)}`;
