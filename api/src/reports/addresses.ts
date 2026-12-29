// Тайлангийн цэгийн хаяг: `point` баганын өмнөх хоосон `*_place` баганыг бөглөнө.
import { DEFS, type Row, type TableKey } from './tables';

/** Координатууд → хаяг, оролтын дарааллаар. */
export type AddressLookup = (lat: number[], lon: number[]) => Promise<(string | null)[]>;
const BATCH = 1000;
const MAX_CACHED = 100_000;

/** 4 орон ≈ 10 м: нэг хашаанд зогссон машины GPS хэлбэлзэл бүрийг дахин асуухгүй. */
const keyOf = (point: string): string => point.split(', ').map((v) => Number(v).toFixed(4)).join(',');

export class Addresses {
  readonly #known = new Map<string, string | null>();
  constructor(private readonly lookup: AddressLookup) {}

  async fill(tables: Partial<Record<TableKey, Row[]>>): Promise<void> {
    const cells: { row: Row; i: number; key: string }[] = [];
    for (const [table, rows] of Object.entries(tables) as [TableKey, Row[]][]) {
      const at = DEFS[table].columns.flatMap((c, i) => (c.type === 'point' ? [i] : []));
      for (const row of rows) for (const i of at) if (typeof row[i] === 'string') cells.push({ row, i: i - 1, key: keyOf(row[i]) });
    }
    if (this.#known.size > MAX_CACHED) this.#known.clear();
    const missing = [...new Set(cells.map((c) => c.key))].filter((k) => !this.#known.has(k));
    for (let n = 0; n < missing.length; n += BATCH) {
      const part = missing.slice(n, n + BATCH);
      const points = part.map((k) => k.split(',').map(Number));
      const found = await this.lookup(points.map((x) => x[0] ?? 0), points.map((x) => x[1] ?? 0));
      part.forEach((k, j) => this.#known.set(k, found[j] ?? null));
    }
    for (const c of cells) c.row[c.i] = this.#known.get(c.key) ?? null;
  }
}
