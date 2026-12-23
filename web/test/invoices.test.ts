import { describe, expect, it, vi } from 'vitest';
import { downloadInvoice, invoiceTitle } from '@/billing/invoice-text';
import { getInvoice, listInvoices } from '@/billing/invoices-api';
import { SETTINGS_NAV } from '@/settings/SettingsNav';

const reply = (status: number, body: unknown) =>
  vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(Response.json(body, { status })));

describe('нэхэмжлэл', () => {
  it('гарчиг: сар, гар, залруулга', () => {
    expect(invoiceTitle({ kind: 'monthly', month: '2027-01' })).toBe('2027 оны 1-р сар');
    expect(invoiceTitle({ kind: 'manual', month: null })).toBe('Гар нэхэмжлэл');
    expect(invoiceTitle({ kind: 'correction', month: null })).toBe('Залруулгын нэхэмжлэл');
  });
  it('дараагийн хуудас: cursor-ыг кодолно; буруу хэлбэрийг барина', async () => {
    const f = reply(200, { outstanding: 0, overdue: 0, items: [], next_cursor: null });
    await listInvoices('a/b', f);
    expect(f.mock.calls[0]?.[0]).toBe('/api/v1/billing/invoices?cursor=a%2Fb');
    await expect(getInvoice('x', reply(200, {}))).rejects.toThrow('Хариуны хэлбэр буруу');
  });
  it('татах: алдааны хариуг файл болгож хадгалахгүй', async () => {
    expect(await downloadInvoice('billing/invoices/x', 'N', 'pdf', reply(404, {}))).toBe(404);
    expect(await downloadInvoice('billing/invoices/x', 'N', 'pdf', vi.fn().mockRejectedValue(new Error('net')))).toBe(
      0,
    );
  });
  it('тохиргооны цэсэнд модулиас үл хамаарч харагдана', () => {
    const item = SETTINGS_NAV.flatMap((g) => g.items).find((i) => i.href === '/settings/invoices');
    expect(item).toEqual({ href: '/settings/invoices', label: 'Нэхэмжлэл' });
  });
});
