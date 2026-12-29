// Урьдчилан шахсан хэсгүүдээс ZIP-ийг дамжуулах явцдаа угсарна: санах ойд нэг хэсгээс илүүг барихгүй. 4 ГБ-аас том бол ZIP64.

import { crc32 } from 'node:zlib';

export interface ZipFile {
  name: string;
  crc: number;
  size: number;
  packed: number;
  /** Дараалсан deflate хэсгүүд: залгахад нэг урсгал болно. */
  parts: readonly string[];
}
const MAX32 = 0xffffffff;
const MAX16 = 0xffff;

interface Head {
  local: Buffer;
  central: Buffer;
}

/** Node-ийн crc32 `Buffer.from('')`-д өмнөх утгыг мартаж 0 буцаадаг. */
export const nextCrc = (raw: Buffer, crc: number): number => (raw.length === 0 ? crc : crc32(raw, crc));

function dosTime(localMs: number): { time: number; date: number } {
  const d = new Date(localMs);
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    date: ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

function head(f: ZipFile, offset: number, at: { time: number; date: number }, max32: number): Head {
  const name = Buffer.from(f.name, 'utf8');
  const big = f.size >= max32 || f.packed >= max32;
  const far = offset >= max32;
  const common = Buffer.alloc(22);
  common.writeUInt16LE(big || far ? 45 : 20, 0);
  common.writeUInt16LE(0x0800, 2); // UTF-8 нэр
  common.writeUInt16LE(8, 4); // deflate
  common.writeUInt16LE(at.time, 6);
  common.writeUInt16LE(at.date, 8);
  common.writeUInt32LE(f.crc, 10);
  common.writeUInt32LE(big ? MAX32 : f.packed, 14);
  common.writeUInt32LE(big ? MAX32 : f.size, 18);
  const extra = (values: number[]): Buffer => {
    if (values.length === 0) return Buffer.alloc(0);
    const b = Buffer.alloc(4 + 8 * values.length);
    b.writeUInt16LE(1, 0);
    b.writeUInt16LE(8 * values.length, 2);
    values.forEach((v, i) => b.writeBigUInt64LE(BigInt(v), 4 + 8 * i));
    return b;
  };
  const sizes = big ? [f.size, f.packed] : [];
  const lengths = (x: Buffer): Buffer => {
    const b = Buffer.alloc(4);
    b.writeUInt16LE(name.length, 0);
    b.writeUInt16LE(x.length, 2);
    return b;
  };
  const localExtra = extra(sizes);
  const centralExtra = extra(far ? [...sizes, offset] : sizes);
  const tail = Buffer.alloc(14);
  tail.writeUInt32LE(far ? MAX32 : offset, 10);
  return {
    local: Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), common, lengths(localExtra), name, localExtra]),
    central: Buffer.concat([Buffer.from([0x50, 0x4b, 0x01, 0x02, 45, 0]), common, lengths(centralExtra), tail, name, centralExtra]),
  };
}

function ending(count: number, size: number, offset: number, max32: number): Buffer {
  const big = count >= MAX16 || size >= max32 || offset >= max32;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(big ? MAX16 : count, 8);
  end.writeUInt16LE(big ? MAX16 : count, 10);
  end.writeUInt32LE(big ? MAX32 : size, 12);
  end.writeUInt32LE(big ? MAX32 : offset, 16);
  if (!big) return end;
  const record = Buffer.alloc(56);
  record.writeUInt32LE(0x06064b50, 0);
  record.writeBigUInt64LE(44n, 4);
  record.writeUInt16LE(45, 12);
  record.writeUInt16LE(45, 14);
  record.writeBigUInt64LE(BigInt(count), 24);
  record.writeBigUInt64LE(BigInt(count), 32);
  record.writeBigUInt64LE(BigInt(size), 40);
  record.writeBigUInt64LE(BigInt(offset), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(offset + size), 8);
  locator.writeUInt32LE(1, 16);
  return Buffer.concat([record, locator, end]);
}

/** `localMs` — файлуудын огноо, орон нутгийн цагаар. `max32` — зөвхөн ZIP64-ийн тестэд. */
export function planZip(files: readonly ZipFile[], localMs: number, max32 = MAX32): { length: number; stream: (read: (key: string) => Promise<Buffer>) => AsyncGenerator<Buffer> } {
  const at = dosTime(localMs);
  let offset = 0;
  const heads = files.map((f) => {
    const h = head(f, offset, at, max32);
    offset += h.local.length + f.packed;
    return h;
  });
  const directory = Buffer.concat(heads.map((h) => h.central));
  const end = ending(files.length, directory.length, offset, max32);
  return {
    length: offset + directory.length + end.length,
    stream: async function* (read) {
      for (const [i, f] of files.entries()) {
        yield (heads[i] as Head).local;
        let sent = 0;
        for (const key of f.parts) {
          const part = await read(key);
          sent += part.length;
          yield part;
        }
        if (sent !== f.packed) throw new Error(`Багцын хэсэг дутуу: ${f.name}`);
      }
      yield directory;
      yield end;
    },
  };
}
