// RFC 4180 CSV: таслалаар, `"` дотор таслал/мөр шилжүүлэг/`""`. Эхний мөр нь толгой. Шинэ хамаарал
// нэмэхгүйн тулд энд (бөөнөөр бүртгэх файл жижиг — ≤ 1 MB). BOM (Excel-ийн UTF-8) хасна.

export class CsvError extends Error {
  constructor(
    message: string,
    readonly line: number,
  ) {
    super(message);
    this.name = 'CsvError';
  }
}

export interface CsvTable {
  header: string[];
  /** Мөр бүр + файлын мөрийн дугаар (1-ээс, толгой = 1) — алдааг хэрэглэгчид заахад. */
  rows: { line: number; values: string[] }[];
}

export function parseCsv(text: string): CsvTable {
  const src = text.startsWith('﻿') ? text.slice(1) : text;
  const records: { line: number; values: string[] }[] = [];
  let field = '';
  let values: string[] = [];
  let quoted = false;
  let line = 1;
  let recordLine = 1;
  let i = 0;
  const endRecord = (): void => {
    values.push(field);
    // Бүрэн хоосон мөр (Excel-ийн төгсгөлийн мөр) алгасна.
    if (!(values.length === 1 && values[0] === '')) records.push({ line: recordLine, values });
    values = [];
    field = '';
  };
  while (i < src.length) {
    const c = src.charAt(i);
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        const next = src[i];
        if (next !== undefined && next !== ',' && next !== '\n' && next !== '\r') {
          throw new CsvError('хаалтын `"`-ийн дараа таслал эсвэл мөрийн төгсгөл байх ёстой', line);
        }
        continue;
      }
      if (c === '\n') line += 1;
      field += c;
      i += 1;
      continue;
    }
    if (c === '"') {
      if (field !== '') throw new CsvError('`"` талбарын дунд — бүх талбарыг хашилтад авна уу', line);
      quoted = true;
      i += 1;
    } else if (c === ',') {
      values.push(field);
      field = '';
      i += 1;
    } else if (c === '\r' || c === '\n') {
      endRecord();
      i += c === '\r' && src[i + 1] === '\n' ? 2 : 1;
      line += 1;
      recordLine = line;
    } else {
      field += c;
      i += 1;
    }
  }
  if (quoted) throw new CsvError('хаагдаагүй `"`', line);
  if (field !== '' || values.length > 0) endRecord();

  const [head, ...rest] = records;
  if (head === undefined) throw new CsvError('файл хоосон', 1);
  const header = head.values.map((h) => h.trim().toLowerCase());
  for (const r of rest) {
    if (r.values.length !== header.length) {
      throw new CsvError(`баганын тоо ${String(r.values.length)}, толгойд ${String(header.length)}`, r.line);
    }
  }
  return { header, rows: rest };
}
