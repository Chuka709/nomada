// Нэхэмжлэл, төлбөр (`/admin/v1/invoices`, `/billing/seller`, `/tenants/:id/billing-details`, ADR-0024 §4–5).
import { z } from 'zod';
import { ApiError, call } from '@/lib/api';
import { downloadInvoice, type FileFormat, InvoiceDoc, type InvoiceState } from './invoice-text';

export const VIEWS = {
  draft: 'Ноорог',
  open: 'Төлөөгүй',
  overdue: 'Хэтэрсэн',
  paid: 'Төлсөн',
  skipped: 'Алгассан',
  all: 'Бүгд',
} as const;
export type View = keyof typeof VIEWS;

const Status = z.enum(['draft', 'issued', 'skipped']);
const Invoice = z.object({
  id: z.string(),
  tenant_id: z.string(),
  tenant_name: z.string(),
  kind: z.enum(['monthly', 'manual', 'correction']),
  status: Status,
  month: z.string().nullable(),
  number: z.string().nullable(),
  corrects_number: z.string().nullable(),
  issued_on: z.string().nullable(),
  due_on: z.string().nullable(),
  total: z.number(),
  outstanding: z.number().nullable(),
  overdue: z.boolean(),
});
export type Invoice = z.infer<typeof Invoice>;
const Summary = z.object({
  drafts: z.number(),
  draft_total: z.number(),
  open: z.number(),
  open_total: z.number(),
  overdue: z.number(),
  overdue_total: z.number(),
});
const InvoiceList = z.object({ summary: Summary, items: z.array(Invoice), next_cursor: z.string().nullable() });
export type InvoiceList = z.infer<typeof InvoiceList>;
const Line = InvoiceDoc.shape.lines.element.extend({ kind: z.enum(['service', 'manual']) });
const InvoiceDetail = InvoiceDoc.extend({
  status: Status,
  tenant_id: z.string(),
  tenant_name: z.string(),
  tenant_status: z.string(),
  lines: z.array(Line),
  balance: z.object({ corrections: z.number(), paid: z.number(), outstanding: z.number() }),
  overdue: z.boolean(),
  unpriced: z.array(z.string()),
  corrections: z.array(z.object({ id: z.string(), number: z.string().nullable(), status: Status, total: z.number() })),
  payments: z.array(
    z.object({
      id: z.string(),
      paid_on: z.string(),
      amount: z.number(),
      method: z.string(),
      reference: z.string().nullable(),
      staff_name: z.string(),
      voided: z.boolean(),
    }),
  ),
  mails: z.array(
    z.object({
      kind: z.string(),
      state: z.string(),
      email: z.string().nullable(),
      sent_at: z.string().nullable(),
      error: z.string().nullable(),
    }),
  ),
});
export type InvoiceDetail = z.infer<typeof InvoiceDetail>;
const Seller = z.object({
  name: z.string(),
  register_no: z.string(),
  address: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  bank_name: z.string(),
  bank_account: z.string(),
  vat_payer: z.boolean(),
});
export type Seller = z.infer<typeof Seller>;
const Details = z.object({
  legal_name: z.string(),
  register_no: z.string().nullable(),
  address: z.string().nullable(),
});
export type Details = z.infer<typeof Details>;

export function stateOf(
  i: Pick<Invoice, 'status' | 'kind' | 'overdue'> & { outstanding: number | null },
): InvoiceState {
  if (i.status !== 'issued') return i.status;
  if (i.kind === 'correction') return 'correction';
  if ((i.outstanding ?? 0) <= 0) return 'paid';
  return i.overdue ? 'overdue' : 'open';
}
/** Улаанбаатарын өнөөдөр: төлбөрийн огнооны анхны утга. */
export const today = (now = new Date()): string => now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Ulaanbaatar' });

export interface ManualLine {
  description: string;
  quantity: number;
  price: number;
}
const path = (id: string): string => `invoices/${encodeURIComponent(id)}`;
const tenantPath = (id: string): string => `tenants/${encodeURIComponent(id)}`;
const put = async (url: string, body: object): Promise<void> => {
  await call(z.null(), url, { method: 'PUT', body });
};
const post = async (url: string, body: object): Promise<void> => {
  await call(z.null(), url, { method: 'POST', body });
};
const Created = z.object({ id: z.string() });

export const listInvoices = (view: View, tenant: string | null, cursor: string | null): Promise<InvoiceList> => {
  const q = new URLSearchParams();
  if (view !== 'all') q.set('state', view);
  if (tenant) q.set('tenant_id', tenant);
  if (cursor) q.set('cursor', cursor);
  return call(InvoiceList, `invoices?${q}`);
};
export const getInvoice = (id: string): Promise<InvoiceDetail> => call(InvoiceDetail, path(id));
export const createInvoice = async (tenant: string, corrects: string | null, reason: string): Promise<string> =>
  (await call(Created, `${tenantPath(tenant)}/invoices`, { method: 'POST', body: { corrects, reason } })).id;
export const refreshInvoice = (id: string): Promise<void> => post(`${path(id)}/refresh`, {});
export const setLines = (id: string, lines: readonly ManualLine[], reason: string): Promise<void> =>
  put(`${path(id)}/lines`, { lines, reason });
export const issueInvoice = async (id: string, total: number, reason: string): Promise<string> =>
  (await call(z.object({ number: z.string() }), `${path(id)}/issue`, { method: 'POST', body: { total, reason } }))
    .number;
export const skipInvoice = (id: string, skip: boolean, reason: string): Promise<void> =>
  post(`${path(id)}/skip`, { skip, reason });
export const addPayment = async (
  id: string,
  body: { paid_on: string; amount: number; method: string; reference: string | null; reason: string },
): Promise<void> => {
  await call(Created, `${path(id)}/payments`, { method: 'POST', body });
};
export const voidPayment = (id: string, reason: string): Promise<void> =>
  post(`invoice-payments/${encodeURIComponent(id)}/void`, { reason });
export const setEbarimt = (id: string, ebarimt: string | null, reason: string): Promise<void> =>
  put(`${path(id)}/ebarimt`, { ebarimt_id: ebarimt, reason });
export const resendInvoice = async (id: string, reason: string): Promise<number> =>
  (await call(z.object({ recipients: z.number() }), `${path(id)}/resend`, { method: 'POST', body: { reason } }))
    .recipients;
export const getSeller = async (): Promise<{ seller: Seller | null }> =>
  call(z.object({ seller: Seller.nullable() }), 'billing/seller');
export const setSeller = (s: Seller, reason: string): Promise<void> => put('billing/seller', { ...s, reason });
export const getDetails = async (tenant: string): Promise<{ details: Details | null }> =>
  call(z.object({ details: Details.nullable() }), `${tenantPath(tenant)}/billing-details`);
export const setDetails = (tenant: string, d: Details, reason: string): Promise<void> =>
  put(`${tenantPath(tenant)}/billing-details`, { ...d, reason });
export async function saveFile(i: Pick<InvoiceDetail, 'id' | 'number'>, format: FileFormat): Promise<void> {
  const status = await downloadInvoice(path(i.id), i.number ?? 'Ноорог', format);
  if (status !== 200) throw new ApiError('Файл татаж чадсангүй. Дахин оролдоно уу', status);
}
