import { describe, expect, it } from 'vitest';
import { CsvError, parseCsv } from '../../src/devices/csv';

describe('parseCsv', () => {
  it('толгой, мөрийн дугаар, CRLF, BOM, төгсгөлийн хоосон мөр', () => {
    const t = parseCsv('﻿External_ID,IMEI\r\nA1,123\r\n\r\nB2,456\r\n');
    expect(t.header).toEqual(['external_id', 'imei']);
    expect(t.rows).toEqual([
      { line: 2, values: ['A1', '123'] },
      { line: 4, values: ['B2', '456'] },
    ]);
  });

  it('хашилт: таслал, "", мөр шилжүүлэг; дараагийн мөрийн дугаар зөв', () => {
    const t = parseCsv('a,b\n"x, y","say ""hi"""\n"multi\nline",z\nlast,1');
    expect(t.rows).toEqual([
      { line: 2, values: ['x, y', 'say "hi"'] },
      { line: 3, values: ['multi\nline', 'z'] },
      { line: 5, values: ['last', '1'] },
    ]);
  });

  it('хоосон талбар', () => {
    expect(parseCsv('a,b,c\n1,,\n').rows).toEqual([{ line: 2, values: ['1', '', ''] }]);
  });

  it('алдаа: баганын тоо, хаагдаагүй хашилт, дунд нь хашилт, хоосон файл', () => {
    const line = (text: string): number => {
      try {
        parseCsv(text);
      } catch (err) {
        if (err instanceof CsvError) return err.line;
        throw err;
      }
      throw new Error('алдаа гараагүй');
    };
    expect(line('a,b\n1,2\n3\n')).toBe(3);
    expect(line('a\n"open\n')).toBe(3);
    expect(line('a\nx"y\n')).toBe(2);
    expect(line('a\n"x"y\n')).toBe(2);
    expect(line('')).toBe(1);
  });
});
