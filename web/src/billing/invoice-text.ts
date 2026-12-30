// Нэхэмжлэлийн хэлбэр, нэршил, татах: харилцагчийн вэб, админ вэб хоёул ашиглана (UI-гүй).
import { t } from '@/i18n/t';
import { z } from 'zod';
import { monthName } from './module-text';

const Line = z.object({ description: z.string(), quantity: z.number(), price: z.number(), amount: z.number() });
export const InvoiceDoc = z.object({
  id: z.string(),
  kind: z.enum(['monthly', 'manual', 'correction']),
  number: z.string().nullable(),
  month: z.string().nullable(),
  corrects: z.object({ id: z.string(), number: z.string().nullable() }).nullable(),
  issued_on: z.string().nullable(),
  due_on: z.string().nullable(),
  seller: z
    .object({
      name: z.string(),
      register_no: z.string(),
      bank_name: z.string(),
      bank_account: z.string(),
      phone: z.string().nullable(),
      email: z.string().nullable(),
    })
    .nullable(),
  buyer: z.object({ name: z.string(), register_no: z.string().nullable(), address: z.string().nullable() }).nullable(),
  vat_rate: z.number(),
  subtotal: z.number(),
  vat: z.number(),
  total: z.number(),
  ebarimt_id: z.string().nullable(),
  lines: z.array(Line),
});
export type InvoiceDoc = z.infer<typeof InvoiceDoc>;

export type InvoiceState = 'draft' | 'skipped' | 'open' | 'overdue' | 'paid' | 'correction';
export const STATE_LABEL: Record<InvoiceState, string> = {
  draft: t('Ноорог'),
  skipped: t('Алгассан'),
  open: t('Төлөөгүй'),
  overdue: t('Хугацаа хэтэрсэн#төлбөр'),
  paid: t('Төлсөн'),
  correction: t('Залруулга'),
};
export const METHOD_LABEL: Record<string, string> = {
  bank: t('Банкны шилжүүлэг'),
  cash: t('Бэлэн#мөнгө'),
  other: t('Бусад'),
};
export const invoiceTitle = (d: Pick<InvoiceDoc, 'kind' | 'month'>): string =>
  d.kind === 'correction' ? t('Залруулгын нэхэмжлэл') : d.month ? monthName(d.month) : t('Гар нэхэмжлэл');

export type FileFormat = 'pdf' | 'xlsx';
/** Файлыг санах ойд татаад хадгална: алдааг хуудсан дээр харуулахын тулд. Буцаах: HTTP код, сүлжээний алдаанд 0. */
export async function downloadInvoice(
  path: string,
  name: string,
  format: FileFormat,
  fetchFn: typeof fetch = fetch,
): Promise<number> {
  let blob: Blob;
  try {
    const res = await fetchFn(`/api/v1/${path}/file?format=${format}`, {
      signal: AbortSignal.timeout(120_000),
      cache: 'no-store',
    });
    if (!res.ok) return res.status;
    blob = await res.blob();
  } catch {
    return 0;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${name}.${format}`;
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 60_000);
  return 200;
}
