// И-мэйл бүр хүлээн авагчийн хэлээр (ADR-0032): нэг ч монгол үг үлдэхгүй, танихгүй хэл монгол болно.
import { describe, expect, it } from 'vitest';
import { InvoiceDoc } from '../../src/billing/invoice-files';
import {
  composeBrief, composeClosing, composeDataExport, composeDocuments, composeInvoice, composeLogin, composeReport, composeSupport, plain, type Text,
} from '../../src/notify/messages';
import { ClosingMail, DataExportMail, DocumentMail, InvoiceMail, LoginMail, MorningBrief, ReportMail, SupportMail } from '../../src/notify/types';

const at = new Date('2027-01-10T04:00:00Z');
const who = { tenant_id: 't', user_id: 'u', id: 'i', attempt: 1, email: 'a@b.test', name: 'Bat', organization: 'Altai', timezone: 'Asia/Ulaanbaatar', queued_at: at };
const doc = (x: object = {}): InvoiceDoc => InvoiceDoc.parse({
  id: 'd', kind: 'monthly', status: 'issued', number: 'N1', month: '2027-01', issued_on: '2027-01-01', due_on: '2027-01-15', corrects: null,
  seller: { name: 'Nomada LLC', register_no: '1', address: 'x', phone: '1', email: 'x@y.test', bank_name: 'Bank', bank_account: '5', vat_payer: false },
  buyer: { name: 'Altai', register_no: null, address: null }, vat_rate: 0, subtotal: 5, vat: 0, total: 5, ebarimt_id: null, lines: [], ...x,
});

const many = { total: 5, machines: 5, units: ['A', 'B', 'C'] };
const BRIEF = {
  alerts: { total: 9, critical: 2, unassigned: 1, owners: [{ name: 'Bat', n: 4 }, { name: 'Saraa', n: 3 }, { name: 'Dorj', n: 1 }] },
  orders: many, silent: many, licences: many, documents: many, maintenance: many,
};
const all = (language: string): Text[] => {
  const m = { ...who, language };
  const report = { ...m, schedule_name: 'Weekly', scope_label: 'Бүх машин', from_date: '2027-01-01', to_date: '2027-01-07', units: 5 };
  const invoice = (kind: string, d = doc(), outstanding = 5): Text => composeInvoice(InvoiceMail.parse({ ...m, invoice_id: 'i', kind, outstanding, doc: d }), 'w');
  const docs = (items: [string, string][], total = items.length): Text =>
    composeDocuments(
      DocumentMail.parse({ ...m, day: '2027-01-10', today: '2027-01-10', total, items: items.map(([kind, expires_on]) => ({ unit_name: 'Truck', plate_number: null, kind, title: null, expires_on })) }), 'w');
  const closing = (kind: string): Text => composeClosing(ClosingMail.parse({ ...m, kind, purge_after: at, finished_at: at }), 'w');
  const size = (bytes: number): Text => composeDataExport(DataExportMail.parse({ ...m, export_id: 'e', bytes, expires_at: at }), 'k', 'w');
  return [
    composeReport(ReportMail.parse({ ...report, done: true }), 'w'), composeReport(ReportMail.parse({ ...report, done: false }), 'w'),
    invoice('issued'), invoice('issued', doc({ month: null }), 0), invoice('due_soon'), invoice('overdue'),
    invoice('issued', doc({ kind: 'correction', month: null, corrects: { id: 'o', number: 'N0' } })),
    docs([['insurance', '2027-01-17']]), docs([['inspection', '2027-01-09'], ['permit', '2027-01-10'], ['registration', '2027-01-11'], ['other', '2027-02-01']], 9),
    composeLogin(LoginMail.parse({ ...m, session_id: 's', browser: null, os: null, signed_in_at: at }), 'w'),
    size(5), size(5 * 1024 ** 2), size(5 * 1024 ** 3),
    composeSupport(SupportMail.parse({ ...m, kind: 'reply', ticket_id: 'k', number: 7, subject: 'Help', category: 'other', urgent: false, user_name: 'Bat' }), 'w'),
    composeBrief(MorningBrief.parse({ ...m, day: '2027-01-10', chat_id: null, content: BRIEF }), 'w'),
    composeBrief(MorningBrief.parse({ ...m, day: '2027-01-10', chat_id: null, content: { alerts: { total: 1, critical: 0, unassigned: 1, owners: [] }, silent: { unknown: true } } }), 'w'),
    composeBrief(MorningBrief.parse({ ...m, day: '2027-01-10', chat_id: null, content: { silent: { unknown: true } } }), 'w'),
    closing('closed'), closing('reminder'), closing('deleted'),
  ];
};
const text = (t: Text): string => `${t.subject}\n${plain(t)}`;

describe('и-мэйлийн хэл', () => {
  it('англи: кирилл үсэггүй; орос: монголоос өөр', () => {
    expect(all('en').map(text).filter((s) => /[\u0400-\u04FF]/.test(s))).toEqual([]);
    const mn = all('mn').map(text);
    all('ru').forEach((t, i) => {
      expect(text(t)).toMatch(/[а-я]/);
      expect(text(t)).not.toBe(mn[i]);
      expect(text(t)).not.toMatch(/[өүӨҮ]/);
    });
  });
  it('тоо, өдрийн хэлбэр', () => {
    const subjects = all('en').map((t) => t.subject);
    expect(subjects).toContain('Invoice for 1/2027: 5 ₮');
    expect(subjects).toContain('Truck: Insurance 7 days left');
    expect(all('en')[8]?.lines.slice(0, 5)).toEqual([
      'Truck · Technical inspection · 2027-01-09, expired 1 day ago', 'Truck · Permit · 2027-01-10, expires today', 'Truck · Certificate · 2027-01-11, 1 day left',
      'Truck · Other document · 2027-02-01, 22 days left', 'and 5 more',
    ]);
  });
  it('танихгүй хэл монгол; манай хайрцагт ирэх нь үргэлж монгол', () => {
    expect(all('xx').map(text)).toEqual(all('mn').map(text));
    const inbox = SupportMail.parse({ ...who, language: 'en', kind: 'inbox', ticket_id: 'k', number: 7, subject: 'Help', category: 'other', urgent: false, user_name: 'Bat' });
    expect(composeSupport(inbox, 'w').title).toBe('Хүсэлт хариу хүлээж байна');
  });
});
