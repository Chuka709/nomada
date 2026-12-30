// Хэвлэх PDF: тухай, график, хүснэгтүүд. Chromium-гүй, Node дотор зурна (ADR-0020 §4). Фонт нь вэбийнхтэй ижил IBM Plex
// Sans-ийн кирилл, латин хэсгийг нэгтгэсэн TTF (`assets/fonts`, OFL).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import { type Language, type T, translator } from '../i18n/t';
import { duration } from './files';
import type { Chart, SensorChart } from './result';
import type { Cell, Column, Row } from './tables';
import type { Zone } from './zone';

/** Хэвлэхэд уншигдах хэмжээ; бүтэн өгөгдөл Excel, CSV-д. */
export const PDF_TABLE_ROWS = 2_000;
export const PDF_ROWS = 10_000;

export interface PdfTable {
  title: string;
  columns: readonly Column[];
  /** Эхний мөрүүд (≤ `PDF_TABLE_ROWS`). */
  rows: readonly Row[];
  total: Row | null;
  count: number;
}
export interface PdfInput {
  title: string;
  subtitle: string;
  about: readonly [string, string][];
  charts: readonly Chart[];
  sensorCharts: readonly SensorChart[];
  tables: readonly PdfTable[];
}

const MARGIN = 36;
const WIDTH = 841.89;
const HEIGHT = 595.28;
const INNER = WIDTH - 2 * MARGIN;
const BOTTOM = HEIGHT - MARGIN - 14;
export const INK = '#1a1f1c';
export const MUTED = '#5c665f';
export const RULE = '#d5dad4';
export const HEAD_FILL = '#eceee9';
/** Дэлгэцийнхтэй ижил (`--chart-1`, `--chart-2`, цайвар). */
const SERIES = ['#008674', '#cf7a12'];
const SIZE = 7.5;
const ROW = 14;
const LINE = 9.5;
const MIN_SIZE = 6;
const PAD = 4;

const FONTS = join(__dirname, '..', '..', 'assets', 'fonts');
let fonts: { regular: Buffer; bold: Buffer } | undefined;
export const loadFonts = (): { regular: Buffer; bold: Buffer } =>
  (fonts ??= { regular: readFileSync(join(FONTS, 'plex-sans-400.ttf')), bold: readFileSync(join(FONTS, 'plex-sans-600.ttf')) });

/** Фонтод байхгүй тэмдэгт (иероглиф, emoji) хоосон дөрвөлжин болохгүй. i18n-raw: нэхэмжлэл монгол хэвээр. */
export const printable = (s: string): string =>
  s.replaceAll('₮', 'төг').replaceAll('≥', '>=').replaceAll('≤', '<=').replace(/[^\u0020-\u00ff\u0401-\u045f\u0490-\u0491\u04ae-\u04af\u04e8-\u04e9–—‘’“”…№\n]/gu, '?');

function number(v: number, digits: number): string {
  const [int = '', frac] = Math.abs(v).toFixed(digits).split('.');
  return `${v < 0 ? '–' : ''}${int.replace(/\B(?=(\d{3})+$)/g, '\u00a0')}${frac === undefined ? '' : `.${frac}`}`;
}
/** Мэдрэгчийн утга: шаардлагатай орон л. */
const value = (v: number): string => number(v, (String(Number(v.toFixed(Math.abs(v) < 0.01 ? 6 : 2))).split('.')[1] ?? '').length);
export function pdfCell(v: Cell, col: Column, zone: Zone): string {
  if (v === null) return '–';
  if (typeof v === 'string') return printable(v);
  if (col.type === 'time') return zone.text(v);
  if (col.type === 'duration') return duration(v);
  if (col.type === 'value') return value(v);
  return number(v, col.type === 'km' ? 2 : col.type === 'speed' ? 1 : 0);
}
const numeric = (c: Column): boolean => ['duration', 'km', 'speed', 'int', 'value'].includes(c.type);

export type Doc = PDFKit.PDFDocument;
const width = (doc: Doc, s: string): number => doc.widthOfString(s);
export function clip(doc: Doc, s: string, w: number): string {
  if (width(doc, s) <= w) return s;
  let [lo, hi] = [0, s.length];
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (width(doc, `${s.slice(0, mid).trimEnd()}…`) <= w) lo = mid;
    else hi = mid - 1;
  }
  return `${s.slice(0, lo).trimEnd()}…`;
}
export const put = (doc: Doc, s: string, x: number, y: number): void => {
  doc.text(s, x, y, { lineBreak: false });
};
export const putRight = (doc: Doc, s: string, right: number, y: number): void => {
  put(doc, s, right - width(doc, s), y);
};

/** Багана бүрийн өргөн: агуулгаараа; багтахгүй бол эхлээд урт текст, дараа нь бүгд агшина. */
const TEXT_MIN = 56;
export function fit(natural: readonly number[], text: readonly boolean[], avail: number): number[] {
  const min = TEXT_MIN;
  const sum = natural.reduce((a, b) => a + b, 0);
  if (sum <= avail) return [...natural];
  const slack = natural.map((w, i) => (text[i] ? Math.max(0, w - min) : 0));
  const total = slack.reduce((a, b) => a + b, 0);
  const cut = Math.min(sum - avail, total);
  const out = natural.map((w, i) => w - (total === 0 ? 0 : ((slack[i] ?? 0) / total) * cut));
  const now = out.reduce((a, b) => a + b, 0);
  return now <= avail ? out : out.map((w) => (w * avail) / now);
}
/** Гарчгийг өргөндөө багтааж мөрлөнө; үг хаяхгүй (багана хамгийн урт үгээсээ нарийн биш). */
export function wrap(doc: Doc, s: string, w: number): string[] {
  const lines: string[] = [];
  for (const word of s.split(' ')) {
    const last = lines.at(-1);
    if (last !== undefined && width(doc, `${last} ${word}`) <= w) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines.map((l) => clip(doc, l, w + 0.5));
}

/** Өргөн хүснэгтийн нүд: хоёр хүртэл мөр, илүүг нь «…»-ээр. */
function twoLines(doc: Doc, s: string, w: number): string[] {
  if (width(doc, s) <= w) return [s];
  const words = s.split(' ');
  let first = words.shift() ?? '';
  while (words.length > 0 && width(doc, `${first} ${words[0] ?? ''}`) <= w) first += ` ${words.shift() ?? ''}`;
  return [first, ...(words.length > 0 ? [words.join(' ')] : [])].map((l) => clip(doc, l, w));
}

function heading(doc: Doc, title: string, note: string, y: number): number {
  doc.font('bold').fontSize(12).fillColor(INK);
  put(doc, title, MARGIN, y);
  const x = MARGIN + width(doc, title) + 8;
  doc.font('regular').fontSize(8.5).fillColor(MUTED);
  put(doc, note, x, y + 3.5);
  return y + 22;
}

/** `start`-аас зурж, дууссан өндрийг буцаана; гарчиг, хэдэн мөр багтахгүй бол шинэ хуудаснаас. */
function drawTable(doc: Doc, t: PdfTable, rows: readonly Row[], zone: Zone, start: number, say: T): number {
  const cells = rows.map((r) => t.columns.map((c, i) => pdfCell(r[i] ?? null, c, zone)));
  const total = t.total?.map((v, i) => (v === null ? '' : pdfCell(v, t.columns[i] as Column, zone)));
  const measure = (split: boolean): number[] => t.columns.map((c, i) => {
    doc.font('regular').fontSize(SIZE);
    // Тоо, цагийн өргөн уртаараа ижил: хамгийн уртыг л. Текстийн өргөн үсгээсээ хамаардаг тул давхардалгүй утга бүрийг.
    const values = new Set(cells.flatMap((r) => (split && c.type === 'time' ? (r[i] ?? '').split(' ') : [r[i] ?? ''])));
    const longest = Math.max(0, ...[...values].map((v) => v.length));
    let widest = 0;
    for (const v of values) if (c.type === 'text' || v.length === longest) widest = Math.max(widest, width(doc, v));
    doc.font('bold');
    widest = Math.max(widest, width(doc, total?.[i] ?? ''));
    const word = Math.max(...printable(c.label).split(' ').map((w) => width(doc, w)));
    return Math.max(widest, word) + 2 * PAD;
  });
  const text = t.columns.map((c) => c.type === 'text');
  let natural = measure(false);
  // Багтахгүй бол цагийг огноо, цаг гэж хоёр мөр болгоно; тэгээд ч багтахгүй бол үсгийг жижгэрүүлнэ. Тоо, цаг тасрах ёсгүй.
  const wide = natural.reduce((a, b) => a + b, 0) > INNER;
  let size = SIZE;
  if (wide) {
    natural = measure(true);
    const pads = natural.length * 2 * PAD;
    const least = natural.reduce((a, w, i) => a + (text[i] ? Math.min(w, TEXT_MIN) : w), 0);
    const ratio = Math.max(MIN_SIZE / SIZE, Math.min(1, (INNER - pads) / (least - pads)));
    size = SIZE * ratio;
    natural = natural.map((w) => (w - 2 * PAD) * ratio + 2 * PAD);
  }
  const widths = fit(natural, text, INNER);
  const xs = widths.map((_, i) => MARGIN + widths.slice(0, i).reduce((a, b) => a + b, 0));
  const right = MARGIN + widths.reduce((a, b) => a + b, 0);
  doc.font('bold').fontSize(size);
  const heads = t.columns.map((c, i) => wrap(doc, printable(c.label), (widths[i] ?? 0) - 2 * PAD));
  const headLines = Math.max(...heads.map((h) => h.length));
  const headHeight = headLines * 9.5 + 7;

  const head = (y: number): number => {
    doc.rect(MARGIN, y, right - MARGIN, headHeight).fill(HEAD_FILL);
    doc.font('bold').fontSize(size).fillColor(MUTED);
    heads.forEach((lines, i) => {
      lines.forEach((line, k) => {
        const ly = y + 4 + (headLines - lines.length + k) * 9.5;
        const x = xs[i] ?? 0;
        if (numeric(t.columns[i] as Column)) putRight(doc, line, x + (widths[i] ?? 0) - PAD, ly);
        else put(doc, line, x + PAD, ly);
      });
    });
    return y + headHeight;
  };
  /** Мөрийг зурж, өндрийг нь буцаана. Хуудсанд багтахгүй бол шинэ хуудаснаас. */
  const line = (values: readonly string[], y: number, font: 'regular' | 'bold', fill?: string): number => {
    doc.font(font).fontSize(size);
    const parts = values.map((v, i) => {
      const w = (widths[i] ?? 0) - 2 * PAD + 0.5;
      return wide && !numeric(t.columns[i] as Column) ? twoLines(doc, v, w) : [clip(doc, v, w)];
    });
    const height = ROW + (Math.max(...parts.map((p) => p.length)) - 1) * LINE;
    let at = y;
    if (at + height > BOTTOM) {
      doc.addPage();
      at = head(MARGIN);
    }
    if (fill) doc.rect(MARGIN, at, right - MARGIN, height).fill(fill);
    doc.font(font).fontSize(size).fillColor(INK);
    parts.forEach((lines, i) => {
      const x = xs[i] ?? 0;
      lines.forEach((s, k) => {
        if (s === '') return;
        const ly = at + 3 + k * LINE;
        if (numeric(t.columns[i] as Column)) putRight(doc, s, x + (widths[i] ?? 0) - PAD, ly);
        else put(doc, s, x + PAD, ly);
      });
    });
    doc.moveTo(MARGIN, at + height).lineTo(right, at + height).lineWidth(0.4).strokeColor(RULE).stroke();
    return at + height;
  };

  const note = rows.length < t.count ? say('{0} мөр. Эхний {1}-г хэвлэв, бүгдийг Excel, CSV файлаас', number(t.count, 0), number(rows.length, 0)) : say('{0} мөр', number(t.count, 0));
  let from = start;
  if (from > MARGIN && from + 22 + headHeight + Math.min(4, cells.length + 1) * ROW > BOTTOM) {
    doc.addPage();
    from = MARGIN;
  }
  let y = heading(doc, t.title, note, from);
  if (t.count === 0) {
    doc.fontSize(9).fillColor(MUTED);
    put(doc, say('Энэ хугацаанд бичлэг алга.'), MARGIN, y);
    return y + ROW;
  }
  y = head(y);
  for (const r of cells) y = line(r, y, 'regular');
  return total ? line(total, y, 'bold', HEAD_FILL) : y;
}

/** 0-ээс эхлэх тэнхлэгийн «цэвэр» дээд утга, алхам: 1, 2, 5 × 10ⁿ. */
export function scale(max: number, whole: boolean): { step: number; top: number } {
  const rough = Math.max(max, whole ? 1 : 0.01) / 4;
  const pow = 10 ** Math.floor(Math.log10(rough));
  const raw = ([1, 2, 5, 10].find((m) => m * pow >= rough) ?? 10) * pow;
  const step = whole ? Math.max(1, Math.round(raw)) : raw;
  return { step, top: Math.max(step, Math.ceil(max / step - 1e-9) * step) };
}

function drawChart(doc: Doc, c: Chart, x: number, y: number, w: number, h: number, say: T): void {
  doc.font('bold').fontSize(9.5).fillColor(INK);
  put(doc, `${c.title}, ${c.unit}`, x, y);
  doc.font('regular').fontSize(7.5).fillColor(MUTED);
  if (c.series.length > 1) {
    let lx = x + w;
    for (let i = c.series.length - 1; i >= 0; i--) {
      const name = c.series[i] ?? '';
      lx -= width(doc, name);
      doc.fillColor(MUTED);
      put(doc, name, lx, y + 2);
      lx -= 11;
      doc.rect(lx, y + 3, 7, 7).fill(SERIES[i] ?? MUTED);
      lx -= 10;
    }
  }
  const totals = c.labels.map((_, k) => c.values.reduce((n, v) => n + (v[k] ?? 0), 0));
  const whole = totals.every((v) => Number.isInteger(v));
  const { step, top } = scale(Math.max(...totals), whole);
  const digits = whole || step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
  const y0 = y + 20;
  doc.font('regular').fontSize(7);
  if (c.kind === 'unit') {
    const names = c.labels.map((l) => clip(doc, printable(l), 110));
    const labelW = Math.max(...names.map((n) => width(doc, n))) + 6;
    const valueW = Math.max(...totals.map((v) => width(doc, number(v, whole ? 0 : 1)))) + 6;
    const plot = w - labelW - valueW;
    const slot = Math.min(18, (h - 32) / names.length);
    names.forEach((n, k) => {
      const by = y0 + k * slot;
      const bar = slot * 0.62;
      const ty = by + bar / 2 - 4.5;
      doc.fillColor(INK);
      putRight(doc, n, x + labelW - 6, ty);
      let bx = x + labelW;
      c.values.forEach((v, i) => {
        const bw = ((v[k] ?? 0) / top) * plot;
        if (bw > 0) doc.rect(bx, by, Math.max(0.5, bw - (i < c.values.length - 1 ? 0.8 : 0)), bar).fill(SERIES[i] ?? MUTED);
        bx += bw;
      });
      doc.fillColor(INK);
      put(doc, number(totals[k] ?? 0, whole ? 0 : 1), bx + 4, ty);
    });
    if (c.more > 0) {
      doc.fillColor(MUTED);
      put(doc, say('Өөр {0} машин хүснэгтэд', number(c.more, 0)), x + labelW, y0 + names.length * slot + 2);
    }
    return;
  }
  const axisW = width(doc, number(top, digits)) + 6;
  const plotH = h - 36;
  const plotW = w - axisW;
  for (let v = 0; v <= top + step / 2; v += step) {
    const gy = y0 + plotH - (v / top) * plotH;
    doc.moveTo(x + axisW, gy).lineTo(x + w, gy).lineWidth(v === 0 ? 0.7 : 0.4).strokeColor(v === 0 ? MUTED : RULE).stroke();
    doc.fillColor(MUTED);
    putRight(doc, number(v, digits), x + axisW - 6, gy - 4.5);
  }
  const slot = plotW / c.labels.length;
  const every = Math.ceil(30 / slot);
  c.labels.forEach((l, k) => {
    let by = y0 + plotH;
    const bw = Math.min(26, slot * 0.7);
    const bx = x + axisW + k * slot + (slot - bw) / 2;
    c.values.forEach((v, i) => {
      const bh = ((v[k] ?? 0) / top) * plotH;
      if (bh > 0) doc.rect(bx, by - bh, bw, bh > 2 && i === 0 ? bh - 0.8 : bh).fill(SERIES[i] ?? MUTED);
      by -= bh;
    });
    if (k % every === 0) {
      doc.fillColor(MUTED);
      const s = l.slice(5);
      put(doc, s, bx + bw / 2 - width(doc, s) / 2, y0 + plotH + 4);
    }
  });
}

/** Бага, ихийг багтаасан жигд тэнхлэг; тогтмол утга голд. 0-ээс эхлэхгүй: 27–28 В-ийн хэлбэлзэл харагдана. */
export function rangeScale(min: number, max: number): number[] {
  const pad = max > min ? 0 : Math.max(1, Math.abs(max) * 0.1);
  const [a, b] = [min - pad, max + pad];
  const pow = 10 ** Math.floor(Math.log10((b - a) / 4));
  const step = ([1, 2, 5, 10].find((m) => m * pow >= ((b - a) / 4) * 0.999) ?? 10) * pow;
  const lo = Math.floor(a / step + 1e-9);
  const hi = Math.max(lo + 1, Math.ceil(b / step - 1e-9));
  return Array.from({ length: hi - lo + 1 }, (_, i) => Number(((lo + i) * step).toPrecision(12)));
}

/** Өдөр бүрийн бага–их зурвас, дунджийн зураас. */
function drawSensorChart(doc: Doc, c: SensorChart, x: number, y: number, w: number, h: number, say: T): void {
  const key = say('Бага–их, зураас нь дундаж');
  doc.font('regular').fontSize(7.5).fillColor(MUTED);
  const keyW = width(doc, key);
  put(doc, key, x + w - keyW, y + 2);
  doc.font('bold').fontSize(9.5).fillColor(INK);
  put(doc, clip(doc, printable(`${c.unit} · ${c.sensor}${c.measure ? `, ${c.measure}` : ''}`), w - keyW - 12), x, y);
  const known = [...c.min, ...c.max].filter((v) => v !== null);
  const ticks = rangeScale(Math.min(...known), Math.max(...known));
  const [lo, hi] = [ticks[0] ?? 0, ticks.at(-1) ?? 1];
  doc.font('regular').fontSize(7);
  const axisW = Math.max(...ticks.map((t) => width(doc, value(t)))) + 6;
  const [y0, plotH, plotW] = [y + 20, h - 36, w - axisW];
  const at = (v: number): number => y0 + plotH - ((v - lo) / (hi - lo)) * plotH;
  for (const t of ticks) {
    doc.moveTo(x + axisW, at(t)).lineTo(x + w, at(t)).lineWidth(0.4).strokeColor(RULE).stroke();
    doc.fillColor(MUTED);
    putRight(doc, value(t), x + axisW - 6, at(t) - 4.5);
  }
  const slot = plotW / c.labels.length;
  const every = Math.ceil(30 / slot);
  c.labels.forEach((l, k) => {
    const mid = x + axisW + (k + 0.5) * slot;
    const [min, max, avg] = [c.min[k] ?? null, c.max[k] ?? null, c.avg[k] ?? null];
    if (min !== null && max !== null && avg !== null) {
      const bw = Math.min(14, slot * 0.6);
      doc.rect(mid - bw / 2, at(max), bw, Math.max(1, at(min) - at(max))).fillOpacity(0.3).fill(SERIES[0] ?? MUTED).fillOpacity(1);
      doc.rect(mid - bw / 2, at(avg) - 0.75, bw, 1.5).fill(SERIES[0] ?? MUTED);
    }
    if (k % every === 0) {
      doc.fillColor(MUTED);
      const s = l.slice(5);
      put(doc, s, mid - width(doc, s) / 2, y0 + plotH + 4);
    }
  });
}

export async function renderPdf(r: PdfInput, zone: Zone, signal: AbortSignal, lang: Language = 'mn'): Promise<Buffer> {
  const say = translator(lang);
  const f = loadFonts();
  const doc = new PDFDocument({
    size: 'A4', layout: 'landscape', margin: 0, bufferPages: true, font: f.regular as unknown as string, lang,
    info: { Title: `${r.title} ${r.subtitle}`, Creator: 'Nomada', Producer: 'Nomada' },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (b: Buffer) => chunks.push(b));
    doc.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    doc.on('error', reject);
  });
  // Алдаа гарвал доорх throw түрүүлж гарна.
  done.catch(() => undefined);
  doc.registerFont('regular', f.regular);
  doc.registerFont('bold', f.bold);

  doc.font('bold').fontSize(18).fillColor(INK);
  put(doc, clip(doc, printable(r.title), INNER), MARGIN, MARGIN);
  doc.font('regular').fontSize(10).fillColor(MUTED);
  put(doc, clip(doc, printable(r.subtitle), INNER), MARGIN, MARGIN + 26);
  let y = MARGIN + 54;
  for (const [k, v] of r.about) {
    doc.font('regular').fontSize(8.5);
    const text = printable(v);
    const h = doc.heightOfString(text, { width: INNER - 130 });
    if (y + h > BOTTOM) {
      doc.addPage();
      y = MARGIN;
    }
    doc.fillColor(MUTED);
    put(doc, printable(k), MARGIN, y);
    doc.fillColor(INK).text(text, MARGIN + 130, y, { width: INNER - 130 });
    y += h + 5;
  }

  const cw = (INNER - 28) / 2;
  const ch = (BOTTOM - MARGIN - 24) / 2;
  const drawings = [
    ...r.charts.map((c) => (x: number, top: number) => {
      drawChart(doc, c, x, top, cw, ch, say);
    }),
    ...r.sensorCharts.map((c) => (x: number, top: number) => {
      drawSensorChart(doc, c, x, top, cw, ch, say);
    }),
  ];
  drawings.forEach((draw, i) => {
    if (i % 4 === 0) doc.addPage();
    draw(MARGIN + (i % 2) * (cw + 28), MARGIN + Math.floor((i % 4) / 2) * (ch + 24));
  });

  let left = PDF_ROWS;
  // Сүүлийн хуудас хагас дүүрсэн бол хүснэгт доор нь үргэлжилнэ.
  let end = drawings.length % 4 === 1 || drawings.length % 4 === 2 ? MARGIN + ch : BOTTOM;
  for (const t of r.tables) {
    signal.throwIfAborted();
    const rows = t.rows.slice(0, Math.min(PDF_TABLE_ROWS, left));
    left -= rows.length;
    if (end + 24 > BOTTOM) {
      doc.addPage();
      end = MARGIN - 24;
    }
    end = drawTable(doc, t, rows, zone, end + 24, say);
    // Түрээс сунгах, /healthz хариулах боломж.
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  const { count } = doc.bufferedPageRange();
  for (let i = 0; i < count; i++) {
    doc.switchToPage(i);
    doc.font('regular').fontSize(7.5).fillColor(MUTED);
    put(doc, clip(doc, printable(`${r.title} · ${r.subtitle}`), INNER - 80), MARGIN, HEIGHT - MARGIN + 2);
    putRight(doc, `${String(i + 1)} / ${String(count)}`, WIDTH - MARGIN, HEIGHT - MARGIN + 2);
  }
  doc.end();
  return done;
}
