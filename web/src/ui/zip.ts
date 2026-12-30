// Zip уншигч (KMZ, XLSX): хөтчийн `DecompressionStream`-ээр, сангүй. Шифрлэсэн, zip64 файлыг дэмжихгүй.
import { t } from '@/i18n/t';
const MAX_UNZIPPED = 100 * 1024 * 1024;

export class ZipError extends Error {
  constructor(readonly tooBig = false) {
    super(tooBig ? t('zip доторх файл хэт том') : t('zip файл гэмтсэн'));
    this.name = 'ZipError';
  }
}

async function inflate(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const source = new ReadableStream<BufferSource>({
    start: (c) => {
      c.enqueue(data);
      c.close();
    },
  });
  const reader = source.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (let r = await reader.read(); !r.done; r = await reader.read()) {
    n += r.value.length;
    if (n > MAX_UNZIPPED) {
      await reader.cancel();
      throw new ZipError(true);
    }
    chunks.push(r.value);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

export interface Zip {
  names: string[];
  read: (name: string) => Promise<Uint8Array<ArrayBuffer>>;
}

export function openZip(file: Uint8Array<ArrayBuffer>): Zip {
  const v = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const entries = new Map<string, { method: number; size: number; offset: number }>();
  try {
    // Төгсгөлийн бичлэг (22 байт + 64 KB хүртэл тайлбар).
    let end = file.length - 22;
    while (end >= 0 && end > file.length - 22 - 65_536 && v.getUint32(end, true) !== 0x06054b50) end -= 1;
    if (end < 0 || v.getUint32(end, true) !== 0x06054b50) throw new ZipError();
    let at = v.getUint32(end + 16, true);
    for (let i = v.getUint16(end + 10, true); i > 0; i -= 1) {
      if (v.getUint32(at, true) !== 0x02014b50) throw new ZipError();
      const len = v.getUint16(at + 28, true);
      entries.set(new TextDecoder().decode(file.subarray(at + 46, at + 46 + len)), {
        method: v.getUint16(at + 10, true),
        size: v.getUint32(at + 20, true),
        offset: v.getUint32(at + 42, true),
      });
      at += 46 + len + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
    }
  } catch {
    throw new ZipError();
  }
  return {
    names: [...entries.keys()],
    read: async (name) => {
      const e = entries.get(name);
      if (!e) throw new ZipError();
      try {
        const start = e.offset + 30 + v.getUint16(e.offset + 26, true) + v.getUint16(e.offset + 28, true);
        const data = file.slice(start, start + e.size);
        if (e.method === 0) return data;
        if (e.method === 8) return await inflate(data);
      } catch (err) {
        if (err instanceof ZipError) throw err;
      }
      throw new ZipError();
    },
  };
}
