// Нэхэмжлэл (`/api/v1/billing/invoices`, M09, ADR-0024): зөвхөн унших.
import { t } from '@/i18n/t';
import { z } from 'zod';
import { call, GeofencesError, parse } from '@/geofences/geofence-api';
import { downloadInvoice, type FileFormat, InvoiceDoc } from './invoice-text';

const InvoiceItem = z.object({
  id: z.string(),
  number: z.string(),
  kind: z.enum(['monthly', 'manual', 'correction']),
  month: z.string().nullable(),
  issued_on: z.string(),
  due_on: z.string(),
  total: z.number(),
  outstanding: z.number(),
  state: z.enum(['open', 'overdue', 'paid', 'correction']),
});
export type InvoiceItem = z.infer<typeof InvoiceItem>;
const InvoiceList = z.object({
  outstanding: z.number(),
  overdue: z.number(),
  items: z.array(InvoiceItem),
  next_cursor: z.string().nullable(),
});
export type InvoiceList = z.infer<typeof InvoiceList>;
const InvoiceDetail = InvoiceItem.extend({
  doc: InvoiceDoc,
  corrections: z.array(z.object({ id: z.string(), number: z.string(), total: z.number() })),
  payments: z.array(z.object({ paid_on: z.string(), amount: z.number(), method: z.string() })),
});
export type InvoiceDetail = z.infer<typeof InvoiceDetail>;

const PATH = 'billing/invoices';
export const listInvoices = async (cursor: string | null, fetchFn: typeof fetch = fetch): Promise<InvoiceList> =>
  parse(InvoiceList, await call(cursor ? `${PATH}?cursor=${encodeURIComponent(cursor)}` : PATH, {}, fetchFn));
export const getInvoice = async (id: string, fetchFn: typeof fetch = fetch): Promise<InvoiceDetail> =>
  parse(InvoiceDetail, await call(`${PATH}/${encodeURIComponent(id)}`, {}, fetchFn));
export async function saveInvoice(i: Pick<InvoiceItem, 'id' | 'number'>, format: FileFormat): Promise<void> {
  const status = await downloadInvoice(`${PATH}/${encodeURIComponent(i.id)}`, i.number, format);
  if (status !== 200) throw new GeofencesError(t('Файл татаж чадсангүй. Дахин оролдоно уу'), status);
}
