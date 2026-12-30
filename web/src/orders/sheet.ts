// Excel (.xlsx), CSV файлыг мөр, нүд болгож уншина. Хөтөч дээр: файл сервер рүү явахгүй. Зөвхөн эхний хуудас.
import { t as tr } from '@/i18n/t';
import { openZip, type Zip } from '@/ui/zip';

export class SheetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SheetError';
  }
}
export type Cell = string | number | null;
export interface Sheet {
  /** `n` — Excel дээрх мөрийн дугаар. */
  rows: { n: number; cells: Cell[] }[];
  /** Хуучин Mac Excel-ийн 1904 оноос тоолдог огноо. */
  date1904: boolean;
}
export const MAX_SHEET_BYTES = 10 * 1024 * 1024;
export const MAX_ROWS = 5000;
const MAX_COLS = 100;

const xml = (text: string): Document => {
  const d = new DOMParser().parseFromString(text, 'text/xml');
  if (d.getElementsByTagName('parsererror').length > 0) throw new SheetError(tr('Excel файл гэмтсэн байна'));
  return d;
};
const all = (d: Document | Element, name: string): Element[] => [...d.getElementsByTagNameNS('*', name)];
/** Бичвэр: `<t>`-үүд, харин дуудлагын тэмдэглэгээг (`rPh`) орхино. */
const textOf = (el: Element): string =>
  all(el, 't')
    .filter((t) => t.parentElement?.localName !== 'rPh')
    .map((t) => t.textContent)
    .join('');
function columnOf(ref: string): number {
  let n = 0;
  for (const c of /^[A-Z]+/.exec(ref)?.[0] ?? '') n = n * 26 + c.charCodeAt(0) - 64;
  return n - 1;
}

async function readXlsx(zip: Zip): Promise<Sheet> {
  const part = async (name: string): Promise<Document> => xml(new TextDecoder().decode(await zip.read(name)));
  if (!zip.names.includes('xl/workbook.xml')) throw new SheetError(tr('Excel (.xlsx) эсвэл CSV файл сонгоно уу'));
  const book = await part('xl/workbook.xml');
  const sheets = all(book, 'sheet');
  const first = sheets.find((s) => (s.getAttribute('state') ?? 'visible') === 'visible') ?? sheets[0];
  const rid = [...(first?.attributes ?? [])].find((a) => a.localName === 'id' && a.name !== 'sheetId')?.value;
  const target = all(await part('xl/_rels/workbook.xml.rels'), 'Relationship')
    .find((r) => r.getAttribute('Id') === rid)
    ?.getAttribute('Target');
  if (!target) throw new SheetError(tr('Excel файлд хуудас алга'));
  const strings = zip.names.includes('xl/sharedStrings.xml')
    ? all(await part('xl/sharedStrings.xml'), 'si').map(textOf)
    : [];
  const sheet = await part(target.startsWith('/') ? target.slice(1) : `xl/${target}`);
  const rows: Sheet['rows'] = [];
  for (const [i, r] of all(sheet, 'row').entries()) {
    const cells: Cell[] = [];
    for (const c of all(r, 'c')) {
      const ref = c.getAttribute('r');
      const col = ref ? columnOf(ref) : cells.length;
      if (col < 0 || col >= MAX_COLS) continue;
      const type = c.getAttribute('t') ?? 'n';
      const v = all(c, 'v')[0]?.textContent ?? '';
      while (cells.length < col) cells.push(null);
      if (type === 's') cells[col] = strings[Number(v)] ?? null;
      else if (type === 'inlineStr') cells[col] = textOf(c);
      else if (type === 'str') cells[col] = v;
      else if (type === 'e') cells[col] = null;
      else cells[col] = v === '' ? null : Number(v);
    }
    rows.push({ n: Number(r.getAttribute('r') ?? i + 1), cells });
  }
  const flag = all(book, 'workbookPr')[0]?.getAttribute('date1904');
  return { rows, date1904: flag === '1' || flag === 'true' };
}

/** Тусгаарлагчийг эхний мөрөөс таана (`;`, таб, `,`); хашилт доторх мөр шилжилт, `""`-г дэмжинэ. */
export function parseCsv(text: string): Sheet {
  const head = text.slice(0, text.search(/[\r\n]|$/));
  const count = (sep: string): number => head.split(sep).length;
  const sep = [';', '\t', ','].reduce((a, b) => (count(b) > count(a) ? b : a));
  const rows: Sheet['rows'] = [];
  let cells: Cell[] = [];
  let cell = '';
  let quoted = false;
  let n = 1;
  const endCell = (): void => {
    cells.push(cell === '' ? null : cell);
    cell = '';
  };
  const endRow = (): void => {
    endCell();
    rows.push({ n, cells });
    cells = [];
    n += 1;
  };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i] ?? '';
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) endCell();
    else if (c === '\n') endRow();
    else if (c !== '\r') cell += c;
  }
  if (cell !== '' || cells.length > 0) endRow();
  return { rows, date1904: false };
}

/** UTF-8/UTF-16, болохгүй бол хуучин Excel-ийн windows-1251. */
function decodeCsv(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1251').decode(bytes);
  }
}

export async function readSheet(file: Blob): Promise<Sheet> {
  if (file.size > MAX_SHEET_BYTES) throw new SheetError(tr('Файл 10 MB-аас том байна'));
  const bytes = new Uint8Array(await file.arrayBuffer());
  let sheet: Sheet;
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    try {
      sheet = await readXlsx(openZip(bytes));
    } catch (err) {
      throw err instanceof SheetError ? err : new SheetError(tr('Excel файл гэмтсэн байна'));
    }
  } else if (bytes[0] === 0xd0 && bytes[1] === 0xcf) {
    throw new SheetError(tr('Хуучин .xls файл байна. Excel дээр «Save As» → .xlsx болгож хадгална уу'));
  } else sheet = parseCsv(decodeCsv(bytes));
  const rows = sheet.rows.filter((r) => r.cells.some((c) => c !== null && String(c).trim() !== ''));
  if (rows.length === 0) throw new SheetError(tr('Файл хоосон байна'));
  if (rows.length > MAX_ROWS + 1)
    throw new SheetError(tr('Нэг файлд {0}-аас олон мөр байж болохгүй', String(MAX_ROWS)));
  return { ...sheet, rows };
}
