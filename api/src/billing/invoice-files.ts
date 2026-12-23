// Нэхэмжлэлийн PDF (A4 босоо) ба XLSX (машин бүрээр). Файл хадгалахгүй: гарсан нэхэмжлэл өөрчлөгддөггүй тул app.invoice_doc-ийн
// өгөгдлөөс хэзээ ч, аль ч процесст (API, админ API, notify) ижил гарна.
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { Sheet, workbook } from '../reports/files';
import { clip, HEAD_FILL, INK, loadFonts, MUTED, printable, put, putRight, RULE } from '../reports/pdf';
import type { Column, Row } from '../reports/tables';
import { Zone } from '../reports/zone';

const Seller = z.object({
  name: z.string(),
  register_no: z.string(),
  address: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  bank_name: z.string(),
  bank_account: z.string(),
});
const Buyer = z.object({ name: z.string(), register_no: z.string().nullable(), address: z.string().nullable() });
const Line = z.object({
  kind: z.enum(['service', 'manual']),
  description: z.string(),
  month: z.string().nullable(),
  item: z.string().nullable(),
  basis: z.enum(['unit', 'tenant']).nullable(),
  /** Сөрөг — буцаалт. */
  quantity: z.number(),
  price: z.number(),
  amount: z.number(),
});
/** `app.invoice_doc()`-ийн буцаадаг бүтэц. */
export const InvoiceDoc = z.object({
  id: z.string(),
  kind: z.enum(['monthly', 'manual', 'correction']),
  status: z.enum(['draft', 'issued', 'skipped']),
  number: z.string().nullable(),
  month: z.string().nullable(),
  corrects: z.object({ id: z.string(), number: z.string().nullable() }).nullable(),
  issued_on: z.string().nullable(),
  due_on: z.string().nullable(),
  seller: Seller.nullable(),
  buyer: Buyer.nullable(),
  vat_rate: z.number(),
  subtotal: z.number(),
  vat: z.number(),
  total: z.number(),
  ebarimt_id: z.string().nullable(),
  lines: z.array(Line),
});
export type InvoiceDoc = z.infer<typeof InvoiceDoc>;

/** `app.invoice_units()`-ийн мөр. */
export interface InvoiceUnitRow {
  month: string;
  unit_id: string;
  unit_name: string | null;
  plate_number: string | null;
  item: string;
  amount: string;
}
export const FILE_FORMATS = ['pdf', 'xlsx'] as const;
export type FileFormat = (typeof FILE_FORMATS)[number];
export const FILE_TYPE: Record<FileFormat, string> = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/** 1234567 → «1,234,567» */
export const amount = (n: number): string => `${n < 0 ? '-' : ''}${String(Math.abs(n)).replace(/\B(?=(\d{3})+$)/g, ',')}`;
export const monthText = (m: string): string => `${m.slice(0, 4)} оны ${String(Number(m.slice(5, 7)))}-р сар`;
export const invoiceTitle = (d: Pick<InvoiceDoc, 'kind' | 'month'>): string =>
  d.kind === 'correction' ? 'Залруулгын нэхэмжлэл' : d.month ? `Нэхэмжлэл, ${monthText(d.month)}` : 'Нэхэмжлэл';
export const fileName = (d: InvoiceDoc, format: FileFormat): string => `${d.number ?? 'Ноорог'}.${format}`;
export const disposition = (name: string): string =>
  `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`;

const W = 595.28;
const H = 841.89;
const M = 48;
const RIGHT = W - M;
const BOTTOM = H - M - 16;
// docs/brand: «Замын N», 16×16.
const MARK =
  'M2 12.5V3.5Q2 3.2 2.11 2.93Q2.23 2.65 2.44 2.44Q2.65 2.23 2.93 2.11Q3.2 2 3.5 2Q4.12 2 4.56 2.44L11.01 8.89Q11.04 8.7 11.11 8.53Q11.23 8.25 11.44 8.04Q11.65 7.83 11.93 7.71Q12.2 7.6 12.5 7.6Q12.8 7.6 13.07 7.71Q13.35 7.83 13.56 8.04Q13.77 8.25 13.89 8.53Q14 8.8 14 9.1V12.5Q14 13.12 13.56 13.56Q13.35 13.77 13.07 13.89Q12.8 14 12.5 14Q12.2 14 11.93 13.89Q11.65 13.77 11.44 13.56L5 7.12V12.5Q5 12.8 4.89 13.07Q4.77 13.35 4.56 13.56Q4.35 13.77 4.07 13.89Q3.8 14 3.5 14Q3.2 14 2.93 13.89Q2.65 13.77 2.44 13.56Q2.23 13.35 2.11 13.07Q2 12.8 2 12.5Z';

/** Багана: тоо, нэгж үнэ, дүнгийн баруун ирмэг. */
const COL = { quantity: 350, price: 440, amount: RIGHT };
const DESC_W = COL.quantity - 60 - (M + 26);

export async function invoicePdf(d: InvoiceDoc): Promise<Buffer> {
  const f = loadFonts();
  const number = d.number ?? 'НООРОГ';
  const doc = new PDFDocument({
    size: 'A4', margin: 0, bufferPages: true, font: f.regular as unknown as string, lang: 'mn',
    info: { Title: `${invoiceTitle(d)} ${number}`, Creator: 'Nomada', Producer: 'Nomada' },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (b: Buffer) => chunks.push(b));
    doc.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    doc.on('error', reject);
  });
  done.catch(() => undefined);
  doc.registerFont('regular', f.regular);
  doc.registerFont('bold', f.bold);

  doc.save().translate(RIGHT - 34, M - 6).scale(2.1);
  doc.path(MARK).fill('#0b6b61');
  doc.circle(12.5, 3.6, 2.2).fill('#e08a1e');
  doc.restore();
  doc.font('bold').fontSize(20).fillColor(INK);
  put(doc, d.kind === 'correction' ? 'ЗАЛРУУЛГЫН НЭХЭМЖЛЭЛ' : 'НЭХЭМЖЛЭЛ', M, M - 4);
  doc.font('regular').fontSize(11).fillColor(MUTED);
  put(doc, `№ ${number}`, M, M + 24);

  let y = M + 58;
  const facts: [string, string][] = [
    ['Огноо', d.issued_on ?? '–'],
    ['Төлөх хугацаа', d.due_on ?? '–'],
    ...(d.month ? [['Үйлчилгээний сар', monthText(d.month)] as [string, string]] : []),
    ...(d.corrects ? [['Залруулж буй нэхэмжлэл', d.corrects.number ?? '–'] as [string, string]] : []),
  ];
  const fw = (RIGHT - M) / Math.max(3, facts.length);
  facts.forEach(([k, v], i) => {
    doc.font('regular').fontSize(8).fillColor(MUTED);
    put(doc, k, M + i * fw, y);
    doc.font('bold').fontSize(10.5).fillColor(INK);
    put(doc, v, M + i * fw, y + 12);
  });
  y += 42;

  const half = (RIGHT - M - 24) / 2;
  const party = (title: string, x: number, name: string, rows: [string, string | null][]): number => {
    doc.font('regular').fontSize(8).fillColor(MUTED);
    put(doc, title, x, y);
    doc.font('bold').fontSize(10.5).fillColor(INK);
    const n = printable(name);
    doc.text(n, x, y + 12, { width: half });
    let at = y + 12 + doc.heightOfString(n, { width: half }) + 3;
    doc.font('regular').fontSize(9);
    for (const [k, v] of rows) {
      if (!v) continue;
      const text = `${k}: ${printable(v)}`;
      doc.fillColor(INK).text(text, x, at, { width: half });
      at += doc.heightOfString(text, { width: half }) + 2;
    }
    return at;
  };
  const s = d.seller;
  const b = d.buyer;
  const ends = [
    party('Нэхэмжлэгч', M, s?.name ?? '–', [
      ['Регистр', s?.register_no ?? null], ['Хаяг', s?.address ?? null], ['Утас', s?.phone ?? null], ['И-мэйл', s?.email ?? null],
    ]),
    party('Төлөгч', M + half + 24, b?.name ?? '–', [['Регистр', b?.register_no ?? null], ['Хаяг', b?.address ?? null]]),
  ];
  y = Math.max(...ends) + 18;

  const head = (): void => {
    doc.rect(M, y, RIGHT - M, 20).fill(HEAD_FILL);
    doc.font('bold').fontSize(8).fillColor(MUTED);
    put(doc, '№', M + 6, y + 6);
    put(doc, 'Үйлчилгээ', M + 26, y + 6);
    putRight(doc, 'Тоо', COL.quantity, y + 6);
    putRight(doc, 'Нэгж үнэ, төг', COL.price, y + 6);
    putRight(doc, 'Дүн, төг', COL.amount - 6, y + 6);
    y += 20;
  };
  const room = (h: number): boolean => {
    if (y + h <= BOTTOM) return false;
    doc.addPage();
    y = M;
    return true;
  };
  head();
  d.lines.forEach((l, i) => {
    doc.font('regular').fontSize(9.5);
    const text = printable(l.description);
    const h = doc.heightOfString(text, { width: DESC_W }) + 10;
    if (room(h)) head();
    doc.font('regular').fontSize(9.5).fillColor(MUTED);
    put(doc, String(i + 1), M + 6, y + 5);
    doc.fillColor(INK).text(text, M + 26, y + 5, { width: DESC_W });
    putRight(doc, amount(l.quantity), COL.quantity, y + 5);
    putRight(doc, amount(l.price), COL.price, y + 5);
    putRight(doc, amount(l.amount), COL.amount - 6, y + 5);
    y += h;
    doc.moveTo(M, y).lineTo(RIGHT, y).lineWidth(0.4).strokeColor(RULE).stroke();
  });

  // Нийт дүн, төлөх заавар салахгүй.
  room(190);
  y += 10;
  const sum = (k: string, v: number, strong = false): void => {
    doc.font(strong ? 'bold' : 'regular').fontSize(strong ? 12 : 9.5).fillColor(strong ? INK : MUTED);
    putRight(doc, k, COL.price, y);
    doc.fillColor(INK);
    putRight(doc, amount(v), COL.amount - 6, y);
    y += strong ? 22 : 16;
  };
  // НӨАТ төлөгч биш бол татваргүйг илт бичнэ: «0» гэвэл тэг хувийн татвар мэт ойлгогдоно.
  if (d.vat_rate > 0) {
    sum('Дүн', d.subtotal);
    sum(`НӨАТ ${String(d.vat_rate)}%`, d.vat);
  }
  sum(d.total < 0 ? 'Буцаах дүн, төг' : 'Нийт дүн, төг', d.total, true);
  if (d.vat_rate === 0) {
    doc.font('regular').fontSize(8).fillColor(MUTED);
    putRight(doc, 'НӨАТ тооцоогүй', COL.amount - 6, y - 6);
    y += 8;
  }

  if (s && d.total > 0) {
    y += 8;
    doc.rect(M, y, 2, 58).fill('#0b6b61');
    doc.font('bold').fontSize(9.5).fillColor(INK);
    put(doc, 'Төлбөр төлөх', M + 12, y);
    const pay: [string, string][] = [['Банк', s.bank_name], ['Данс', `${s.bank_account}, ${s.name}`], ['Гүйлгээний утга', number]];
    pay.forEach(([k, v], i) => {
      doc.font('regular').fontSize(9.5).fillColor(MUTED);
      put(doc, k, M + 12, y + 16 + i * 14);
      doc.font(i === 0 ? 'regular' : 'bold').fillColor(INK);
      put(doc, clip(doc, printable(v), RIGHT - M - 120), M + 110, y + 16 + i * 14);
    });
    y += 74;
  }
  y += 16;
  doc.font('regular').fontSize(9).fillColor(MUTED);
  put(doc, 'Нэхэмжлэл гаргасан: ................................................ /гарын үсэг, тамга/', M, y);

  const { count } = doc.bufferedPageRange();
  for (let i = 0; i < count; i++) {
    doc.switchToPage(i);
    if (d.status !== 'issued') {
      doc.save().rotate(-35, { origin: [W / 2, H / 2] }).opacity(0.08).font('bold').fontSize(96).fillColor(INK);
      put(doc, 'НООРОГ', W / 2 - doc.widthOfString('НООРОГ') / 2, H / 2 - 60);
      doc.restore();
    }
    doc.font('regular').fontSize(7.5).fillColor(MUTED);
    put(doc, `Нэхэмжлэл ${number}`, M, H - M + 2);
    putRight(doc, `${String(i + 1)} / ${String(count)}`, RIGHT, H - M + 2);
  }
  doc.end();
  return done;
}

const ITEM_ORDER = ['unit', 'alerts', 'reports', 'delivery', 'commands', 'integration'];
const ITEM_LABEL: Record<string, string> = {
  unit: 'Машин', alerts: 'Анхааруулга', reports: 'Тайлан', delivery: 'Хүргэлт', commands: 'Алсын удирдлага', integration: 'Гадны холболт',
};

/** Мөр бүр нэг машины нэг сар, багана бүр нэг үйлчилгээ. */
export function pivot(units: readonly InvoiceUnitRow[]): { columns: Column[]; rows: Row[]; total: Row } {
  const items = [...new Set(units.map((u) => u.item))].sort((a, b) => ITEM_ORDER.indexOf(a) - ITEM_ORDER.indexOf(b));
  const at = new Map(items.map((x, i) => [x, i + 3]));
  const byUnit = new Map<string, Row>();
  const total: Row = ['Нийт', null, null, ...items.map(() => 0), 0];
  const last = items.length + 3;
  for (const u of units) {
    const key = `${u.month}|${u.unit_id}`;
    let row = byUnit.get(key);
    if (!row) byUnit.set(key, (row = [monthText(u.month), u.unit_name ?? '', u.plate_number, ...items.map(() => null), 0]));
    for (const r of [row, total]) for (const i of [at.get(u.item) ?? last, last]) r[i] = Number(r[i] ?? 0) + Number(u.amount);
  }
  return {
    columns: [
      { key: 'month', label: 'Сар', type: 'text' },
      { key: 'unit', label: 'Машин', type: 'text' },
      { key: 'plate', label: 'Улсын дугаар', type: 'text' },
      ...items.map((x): Column => ({ key: x, label: `${ITEM_LABEL[x] ?? x}, ₮`, type: 'int' })),
      { key: 'total', label: 'Нийт, ₮', type: 'int' },
    ],
    rows: [...byUnit.values()],
    total,
  };
}

export function invoiceXlsx(d: InvoiceDoc, units: readonly InvoiceUnitRow[]): Buffer {
  const zone = new Zone('Asia/Ulaanbaatar');
  const lines = new Sheet('Мөрүүд', 2, [
    { key: 'description', label: 'Үйлчилгээ', type: 'text' },
    { key: 'quantity', label: 'Тоо', type: 'int' },
    { key: 'price', label: 'Нэгж үнэ, ₮', type: 'int' },
    { key: 'amount', label: 'Дүн, ₮', type: 'int' },
  ], zone);
  lines.write(d.lines.map((l) => [l.description, l.quantity, l.price, l.amount]));
  const sheets = [{ name: 'Мөрүүд', entry: lines.end(['Дүн', null, null, d.subtotal]) }];
  if (units.length > 0) {
    const p = pivot(units);
    const sheet = new Sheet('Машинаар', 3, p.columns, zone);
    sheet.write(p.rows);
    sheets.push({ name: 'Машинаар', entry: sheet.end(p.total) });
  }
  const about: [string, string][] = [
    ['Нэхэмжлэл', d.number ?? 'Ноорог'],
    ...(d.corrects ? [['Залруулж буй нэхэмжлэл', d.corrects.number ?? ''] as [string, string]] : []),
    ...(d.month ? [['Үйлчилгээний сар', monthText(d.month)] as [string, string]] : []),
    ['Огноо', d.issued_on ?? ''],
    ['Төлөх хугацаа', d.due_on ?? ''],
    ['Нэхэмжлэгч', d.seller?.name ?? ''],
    ['Төлөгч', d.buyer?.name ?? ''],
    ['Дүн', `${amount(d.subtotal)} ₮`],
    [d.vat_rate > 0 ? `НӨАТ ${String(d.vat_rate)}%` : 'НӨАТ', d.vat_rate > 0 ? `${amount(d.vat)} ₮` : 'Тооцоогүй'],
    ['Нийт', `${amount(d.total)} ₮`],
  ];
  return workbook(about, sheets, 'Нэхэмжлэл');
}

export const invoiceFile = (d: InvoiceDoc, format: FileFormat, units: readonly InvoiceUnitRow[]): Promise<Buffer> =>
  format === 'pdf' ? invoicePdf(d) : Promise.resolve(invoiceXlsx(d, units));
