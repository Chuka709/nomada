// Тайлангийн файл: CSV ба XLSX. Нэмэлт сангүй: XLSX нь ZIP доторх XML. Мөрийг хэсгээр шахаж, санах ойд задгай барихгүй.
import { constants, crc32, deflateRawSync } from 'node:zlib';
import type { Cell, Column, Row } from './tables';
import type { Zone } from './zone';

const pad = (n: number): string => String(n).padStart(2, '0');
export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  return `${String(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

/** Excel, LibreOffice `=`, `+`, `-`, `@`-аар эхэлсэн текстийг томьёо гэж ажиллуулна (CSV injection). */
const safe = (v: string): string => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
const quote = (v: string): string => (/[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);

/** Чөлөөт текст: томьёо, таслал, хашилтаас хамгаалсан. */
export const csvText = (v: string): string => quote(safe(v));

function csvCell(v: Cell, col: Column, zone: Zone): string {
  if (v === null) return '';
  if (typeof v === 'string') return quote(col.type === 'text' ? safe(v) : v);
  if (col.type === 'time') return zone.text(v);
  if (col.type === 'duration') return duration(v);
  return String(v);
}
export const csvHead = (cols: readonly Column[]): string => `\uFEFF${cols.map((x) => quote(x.label)).join(',')}\r\n`;
export const csvRow = (row: Row, cols: readonly Column[], zone: Zone): string =>
  `${cols.map((col, i) => csvCell(row[i] ?? null, col, zone)).join(',')}\r\n`;

interface Entry {
  name: string;
  crc: number;
  size: number;
  packed: Buffer[];
  packedSize: number;
}

/** Нэг файлын агуулгыг хэсгээр шахна: SYNC_FLUSH-ээр төгссөн хэсгүүд залгагдаад нэг deflate урсгал болно. */
class Member {
  readonly entry: Entry;
  constructor(name: string) {
    this.entry = { name, crc: 0, size: 0, packed: [], packedSize: 0 };
  }
  write(text: string): void {
    this.#push(Buffer.from(text, 'utf8'), constants.Z_SYNC_FLUSH);
  }
  end(): Entry {
    this.#push(Buffer.alloc(0), constants.Z_FINISH);
    return this.entry;
  }
  #push(raw: Buffer, finishFlush: number): void {
    const e = this.entry;
    e.crc = crc32(raw, e.crc);
    e.size += raw.length;
    const packed = deflateRawSync(raw, { finishFlush });
    e.packed.push(packed);
    e.packedSize += packed.length;
  }
}

const DOS_1980 = 0x0021;
function zip(entries: readonly Entry[]): Buffer {
  const out: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0); // хувилбар
    common.writeUInt16LE(0x0800, 2); // UTF-8 нэр
    common.writeUInt16LE(8, 4); // deflate
    common.writeUInt16LE(DOS_1980, 8);
    common.writeUInt32LE(e.crc, 10);
    common.writeUInt32LE(e.packedSize, 14);
    common.writeUInt32LE(e.size, 18);
    common.writeUInt16LE(name.length, 22);
    const sig = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
    const at = offset;
    for (const b of [sig, common, name, ...e.packed]) {
      out.push(b);
      offset += b.length;
    }
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(at, 10);
    central.push(Buffer.from([0x50, 0x4b, 0x01, 0x02, 20, 0]), common, tail, name);
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...out, dir, end]);
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
/** XML 1.0-д хориотой удирдах тэмдэгтийг (төхөөрөмжийн нэрээс ирж болно) хасна. */
const esc = (v: string): string =>
  v
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

// styles.xml-ийн cellXfs-ийн дараалал.
const STYLE = { text: 0, head: 1, time: 2, date: 3, duration: 4, decimal2: 5, decimal1: 6, int: 7 } as const;
const BOLD = 7; // 1…7 → 8…14
const styleOf = (col: Column): number => {
  if (col.type === 'time' || col.type === 'date' || col.type === 'duration' || col.type === 'int') return STYLE[col.type];
  if (col.type === 'km') return STYLE.decimal2;
  return col.type === 'speed' ? STYLE.decimal1 : STYLE.text;
};
const STYLES = `${XML}<styleSheet xmlns="${MAIN}"><numFmts count="3"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd\\ hh:mm:ss"/><numFmt numFmtId="165" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="166" formatCode="0.0"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE6EEF0"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="15">${[0, 1]
  .flatMap((font) =>
    (font === 0 ? [0, -1, 164, 165, 46, 2, 166, 3] : [0, 164, 165, 46, 2, 166, 3]).map((fmt) =>
      fmt === -1
        ? '<xf fontId="1" fillId="2" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>'
        : `<xf numFmtId="${String(fmt)}" fontId="${String(font)}" applyNumberFormat="1" applyFont="1"/>`,
    ),
  )
  .join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
const bold = (style: number): number => (style === 0 ? 8 : style + BOLD);
const WIDTH: Record<Column['type'], number> = { text: 22, time: 20, date: 12, duration: 13, km: 13, speed: 12, int: 11, value: 12, point: 22 };

const DAY_MS = 86_400_000;
/** 1970-01-01-ийн Excel дугаар. */
const EPOCH = 25_569;
const str = (v: string, s: number): string => `<c t="inlineStr" s="${String(s)}"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
const num = (v: number, s: number): string => `<c s="${String(s)}"><v>${String(v)}</v></c>`;

function xlsxRow(row: Row, cols: readonly Column[], zone: Zone, total = false): string {
  const cells = cols.map((col, i) => {
    const v = row[i] ?? null;
    const s = total ? bold(styleOf(col)) : styleOf(col);
    if (v === null) return `<c s="${String(s)}"/>`;
    if (typeof v === 'string') {
      return col.type === 'date' && !total
        ? num(Date.parse(`${v}T00:00:00Z`) / DAY_MS + EPOCH, s)
        : str(v, total ? bold(STYLE.text) : STYLE.text);
    }
    if (col.type === 'time') return num(zone.local(v) / DAY_MS + EPOCH, s);
    return num(col.type === 'duration' ? v / DAY_MS : v, s);
  });
  return `<row>${cells.join('')}</row>`;
}

/** Нэг хуудас. Хуудасны нэр ≤ 31 тэмдэгт, `[]:*?/\` оролгүй байх нь дуудагчийн үүрэг. */
export class Sheet {
  readonly #file: Member;
  constructor(
    readonly name: string,
    index: number,
    private readonly cols: readonly Column[],
    private readonly zone: Zone,
  ) {
    this.#file = new Member(`xl/worksheets/sheet${String(index)}.xml`);
    const widths = cols
      .map((x, i) => `<col min="${String(i + 1)}" max="${String(i + 1)}" width="${String(x.key.endsWith('_place') ? 42 : WIDTH[x.type])}" customWidth="1"/>`)
      .join('');
    this.#file.write(
      `${XML}<worksheet xmlns="${MAIN}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths}</cols><sheetData><row ht="32" customHeight="1">${cols.map((x) => str(x.label, STYLE.head)).join('')}</row>`,
    );
  }
  write(rows: readonly Row[]): void {
    if (rows.length > 0) this.#file.write(rows.map((r) => xlsxRow(r, this.cols, this.zone)).join(''));
  }
  end(total: Row | null): Entry {
    this.#file.write(`${total ? xlsxRow(total, this.cols, this.zone, true) : ''}</sheetData></worksheet>`);
    return this.#file.end();
  }
}

/** `about` — эхний хуудас: «нэр, утга» мөрүүд. */
export function workbook(
  about: readonly (readonly [string, string])[],
  sheets: readonly { name: string; entry: Entry }[],
  aboutName = 'Тайлангийн тухай',
): Buffer {
  const file = (name: string, text: string): Entry => {
    const m = new Member(name);
    m.write(text);
    return m.end();
  };
  const names = [aboutName, ...sheets.map((s) => s.name)];
  const ids = names.map((_, i) => i + 1);
  const sheetType = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  return zip([
    file(
      '[Content_Types].xml',
      `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${sheetType}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${sheetType}.styles+xml"/>${ids.map((i) => `<Override PartName="/xl/worksheets/sheet${String(i)}.xml" ContentType="${sheetType}.worksheet+xml"/>`).join('')}</Types>`,
    ),
    file(
      '_rels/.rels',
      `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ),
    file(
      'xl/workbook.xml',
      `${XML}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${String(i + 1)}" r:id="rId${String(i + 1)}"/>`).join('')}</sheets></workbook>`,
    ),
    file(
      'xl/_rels/workbook.xml.rels',
      `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${ids.map((i) => `<Relationship Id="rId${String(i)}" Type="${REL}/worksheet" Target="worksheets/sheet${String(i)}.xml"/>`).join('')}<Relationship Id="rId${String(ids.length + 1)}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    ),
    file('xl/styles.xml', STYLES),
    file(
      'xl/worksheets/sheet1.xml',
      `${XML}<worksheet xmlns="${MAIN}"><cols><col min="1" max="1" width="28" customWidth="1"/><col min="2" max="2" width="90" customWidth="1"/></cols><sheetData>${about.map(([k, v]) => `<row>${str(k, bold(STYLE.text))}${str(v, STYLE.text)}</row>`).join('')}</sheetData></worksheet>`,
    ),
    ...sheets.map((s) => s.entry),
  ]);
}
