// Тогтмол seed-тэй PRNG ба UUIDv7: seed дахин ажиллахад ижил ID, ижил өгөгдөл гарна
// (ON CONFLICT DO NOTHING-оор давтан ажиллуулахад сан өөрчлөгдөхгүй).

export type Rng = () => number;

export function createRng(seed: string): Rng {
  // FNV-1a → mulberry32
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const int = (rng: Rng, min: number, max: number): number => min + Math.floor(rng() * (max - min + 1));

export function pick<T>(rng: Rng, items: readonly T[]): T {
  const item = items[Math.floor(rng() * items.length)];
  if (item === undefined) throw new Error('pick: хоосон жагсаалт');
  return item;
}

const hex = (rng: Rng, n: number): string =>
  Array.from({ length: n }, () => Math.floor(rng() * 16).toString(16)).join('');

/** RFC 9562 UUIDv7: 48 бит миллисекунд + version 7 + variant 10 + санамсаргүй. */
export function uuidv7(rng: Rng, unixMs: number): string {
  const ts = unixMs.toString(16).padStart(12, '0');
  const variant = (8 + Math.floor(rng() * 4)).toString(16);
  return `${ts.slice(0, 8)}-${ts.slice(8, 12)}-7${hex(rng, 3)}-${variant}${hex(rng, 3)}-${hex(rng, 12)}`;
}

/** 14 оронтой тоонд Luhn-ийн шалгах орон нэмж 15 оронтой IMEI болгоно. */
export function withLuhn(body: string): string {
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    let d = Number(body[body.length - 1 - i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return body + String((10 - (sum % 10)) % 10);
}
