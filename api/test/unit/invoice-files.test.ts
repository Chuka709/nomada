import { describe, expect, it } from 'vitest';
import { amount, disposition, fileName, invoicePdf, invoiceTitle, type InvoiceDoc, invoiceXlsx, pivot } from '../../src/billing/invoice-files';
import { composeInvoice } from '../../src/notify/messages';
import type { InvoiceMail } from '../../src/notify/types';

const line = (description: string, quantity: number, price: number): InvoiceDoc['lines'][number] => ({
  kind: 'service', description, month: '2027-01', item: 'unit', basis: 'unit', quantity, price, amount: quantity * price,
});
const doc = (x: Partial<InvoiceDoc> = {}): InvoiceDoc => ({
  id: 'i', kind: 'monthly', status: 'issued', number: 'N2027-00042', month: '2027-01', corrects: null, issued_on: '2027-01-01', due_on: '2027-01-15',
  seller: { name: 'Номада ХХК', register_no: '1', address: null, phone: null, email: null, bank_name: 'Банк', bank_account: '5000' },
  buyer: { name: 'Демо ХХК', register_no: null, address: null },
  vat_rate: 10, subtotal: 308_000, vat: 30_800, total: 338_800, ebarimt_id: null,
  lines: [line('Машин', 12, 20_000), line('Нөхөлт, 2026 оны 12-р сар: Машин', 2, 20_000)],
  ...x,
});
const pages = (b: Buffer): number => b.toString('latin1').match(/\/Type \/Page\b/g)?.length ?? 0;
const mail = (kind: InvoiceMail['kind'], d = doc(), outstanding = d.total): InvoiceMail => ({
  tenant_id: 't', invoice_id: 'i', kind, user_id: 'u', attempt: 1, queued_at: new Date(0), email: 'a@b.test', name: 'А', outstanding, doc: d, message_id: 'm', language: 'mn',
});

describe('нэхэмжлэлийн файл', () => {
  it('мөнгө, гарчиг, файлын нэр', () => {
    expect([amount(0), amount(1_234_567), amount(-20_000)]).toEqual(['0', '1,234,567', '-20,000']);
    expect(invoiceTitle(doc())).toBe('Нэхэмжлэл, 2027 оны 1-р сар');
    expect(invoiceTitle(doc({ kind: 'correction', month: null }))).toBe('Залруулгын нэхэмжлэл');
    expect(fileName(doc({ number: null }), 'pdf')).toBe('Ноорог.pdf');
    expect(disposition('Ноорог.pdf')).toBe(`attachment; filename="______.pdf"; filename*=UTF-8''${encodeURIComponent('Ноорог.pdf')}`);
  });

  it('PDF: ердийн нь нэг хуудас, олон мөр шинэ хуудсанд', async () => {
    const one = await invoicePdf(doc());
    expect(one.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pages(one)).toBe(1);
    expect(pages(await invoicePdf(doc({ lines: Array.from({ length: 100 }, () => line('Урт нэр '.repeat(20), 1, 1)) })))).toBeGreaterThan(3);
  });
  it('ноорог: нэхэмжлэгчгүй ч зурагдана', async () => {
    expect(pages(await invoicePdf(doc({ status: 'draft', number: null, issued_on: null, due_on: null, seller: null, buyer: null, vat_rate: 0, vat: 0, lines: [] })))).toBe(1);
  });

  it('машин бүрээр: сар, машин тус бүр нэг мөр, нийт нь дүнтэй таарна', () => {
    const u = (month: string, id: string, item: string, a: string) => ({ month, unit_id: id, unit_name: `U${id}`, plate_number: null, item, amount: a });
    const p = pivot([u('2027-01', '1', 'reports', '2000'), u('2027-01', '1', 'unit', '20000'), u('2026-12', '1', 'unit', '20000'), u('2027-01', '2', 'unit', '-20000')]);
    expect(p.columns.map((c) => c.label)).toEqual(['Сар', 'Машин', 'Улсын дугаар', 'Машин, ₮', 'Тайлан, ₮', 'Нийт, ₮']);
    expect(p.rows).toEqual([
      ['2027 оны 1-р сар', 'U1', null, 20_000, 2_000, 22_000],
      ['2026 оны 12-р сар', 'U1', null, 20_000, null, 20_000],
      ['2027 оны 1-р сар', 'U2', null, -20_000, null, -20_000],
    ]);
    expect(p.total).toEqual(['Нийт', null, null, 20_000, 2_000, 22_000]);
  });
  it('XLSX: машингүй бол «Машинаар» хуудасгүй', () => {
    const units = [{ month: '2027-01', unit_id: '1', unit_name: 'U', plate_number: null, item: 'unit', amount: '1' }];
    expect(invoiceXlsx(doc(), units).includes('sheet3.xml')).toBe(true);
    expect(invoiceXlsx(doc(), []).includes('sheet3.xml')).toBe(false);
  });
});

describe('нэхэмжлэлийн захидал', () => {
  it('гарсан: дүн, данс, гүйлгээний утга', () => {
    const t = composeInvoice(mail('issued'), 'https://w');
    expect(t.subject).toBe('Нэхэмжлэл, 2027 оны 1-р сар: 338,800 ₮');
    expect(t.lines).toContain('Гүйлгээний утга: N2027-00042');
    expect(t.link.url).toBe('https://w/settings/invoices?id=i');
  });
  it('0 төгрөгийн нэхэмжлэлд данс, хугацаа үгүй', () => {
    expect(composeInvoice(mail('issued', doc({ subtotal: 0, vat: 0, total: 0 })), 'w').lines.join()).not.toMatch(/Данс|хугацаа/);
  });
  it('сануулга: үлдэгдэл, бүтэн дүн биш', () => {
    expect(composeInvoice(mail('due_soon', doc(), 100_000), 'w').lines).toContain('Төлөх үлдэгдэл: 100,000 ₮');
    expect(composeInvoice(mail('overdue'), 'w').subject).toBe('Төлбөрийн хугацаа хэтэрсэн: N2027-00042');
  });
  it('залруулга: аль нэхэмжлэлийнх', () => {
    const d = doc({ kind: 'correction', month: null, corrects: { id: 'o', number: 'N2026-00001' }, subtotal: -20_000, vat: 0, total: -20_000 });
    const t = composeInvoice(mail('issued', d), 'w');
    expect(t.lines[0]).toBe('N2026-00001 нэхэмжлэлийг залруулсан дүн: -20,000 ₮');
  });
});
