// Тайлангийн график: зөвхөн хүснэгтийн мөрөөс тооцно, тиймээс хүснэгттэй зөрөхгүй (ADR-0020 §4).
import { localUnit, type Measures, METRIC } from '../common/measures';
import { MN, type T } from '../i18n/t';
import type { Chart } from './result';
import { DEFS, type Row, type TableKey } from './tables';

export const TOP_UNITS = 20;
const HOUR = 3_600_000;
const num = (v: unknown): number => (typeof v === 'number' ? v : 0);
const round = (v: number): number => Math.round(v * 100) / 100;

interface Source {
  key: string;
  title: string;
  unit: string;
  kind: Chart['kind'];
  table: TableKey;
  series: string[];
  /** Мөрөөс цуврал бүрийн утга. */
  pick: (cell: (key: string) => unknown) => number[];
}
const KM = {
  unit: 'км',
  series: ['Мэдээлэлтэй', 'Холбоогүй үед'],
  pick: (cell: (key: string) => unknown) => [num(cell('km')) - num(cell('silent_km')), num(cell('silent_km'))],
};
const ENGINE = {
  unit: 'цаг',
  series: ['Хөдөлгөөнтэй', 'Сул зогсолт'],
  pick: (cell: (key: string) => unknown) => [num(cell('moving')) / HOUR, num(cell('idle')) / HOUR],
};
const SOURCES: Source[] = [
  { key: 'km_day', title: 'Гүйлт өдрөөр', kind: 'day', table: 'daily', ...KM },
  { key: 'km_unit', title: 'Гүйлт машинаар', kind: 'unit', table: 'summary', ...KM },
  { key: 'engine_day', title: 'Мото цаг өдрөөр', kind: 'day', table: 'engine_hours', ...ENGINE },
  { key: 'engine_unit', title: 'Мото цаг машинаар', kind: 'unit', table: 'engine_hours', ...ENGINE },
  { key: 'speeding_unit', title: 'Хурд хэтрэлт машинаар', kind: 'unit', table: 'speeding', unit: 'удаа', series: ['Хэтрэлт'], pick: () => [1] },
  {
    key: 'route_unit', title: 'Амласан цагтаа очсон цэг', kind: 'unit', table: 'routes', unit: 'цэг#тоо', series: ['Цагтаа', 'Хоцорсон'],
    pick: (cell) => [num(cell('on_time')), num(cell('late'))],
  },
];

/** Мөр ирэх бүрд нэмнэ. Нэг өдрийн, нэг машины график юу ч харьцуулахгүй тул гаргахгүй. */
export class Charts {
  readonly #sources: { def: Source; sums: Map<string, { label: string; values: number[] }> }[];

  constructor(
    tables: ReadonlySet<TableKey>,
    private readonly dates: readonly string[],
    private readonly t: T = MN,
    private readonly measures: Measures = METRIC,
  ) {
    this.#sources = SOURCES.filter((s) => tables.has(s.table) && (s.kind === 'unit' || dates.length > 1)).map((def) => ({ def, sums: new Map() }));
  }

  /** `unitId` — ижил нэртэй машинууд нийлэхгүй. */
  add(table: TableKey, unitId: string, rows: readonly Row[]): void {
    for (const { def, sums } of this.#sources) {
      if (def.table !== table) continue;
      const columns = DEFS[table].columns;
      for (const row of rows) {
        const cell = (key: string): unknown => row[columns.findIndex((c) => c.key === key)];
        const label = cell(def.kind === 'day' ? 'date' : 'unit');
        if (typeof label !== 'string') continue;
        const id = def.kind === 'day' ? label : unitId;
        const sum = sums.get(id) ?? { label, values: def.series.map(() => 0) };
        def.pick(cell).forEach((v, i) => (sum.values[i] = num(sum.values[i]) + v));
        sums.set(id, sum);
      }
    }
  }

  result(): Chart[] {
    const out: Chart[] = [];
    const total = (x: { values: number[] }): number => x.values.reduce((a, b) => a + b, 0);
    for (const { def, sums } of this.#sources) {
      const some = [...sums.values()].filter((x) => total(x) > 0);
      if (some.length === 0 || (def.kind === 'unit' && some.length < 2)) continue;
      const list =
        def.kind === 'day'
          ? this.dates.map((d) => sums.get(d) ?? { label: d, values: def.series.map(() => 0) })
          : some.sort((a, b) => total(b) - total(a) || a.label.localeCompare(b.label)).slice(0, TOP_UNITS);
      const { factor, unit } = localUnit(def.unit, this.measures, this.t);
      out.push({
        key: def.key,
        title: this.t(def.title),
        unit: factor === 1 ? this.t(def.unit) : unit,
        kind: def.kind,
        series: def.series.map((s) => this.t(s)),
        labels: list.map((x) => x.label),
        values: def.series.map((_, i) => list.map((x) => round(num(x.values[i]) * factor))),
        more: def.kind === 'unit' ? Math.max(0, some.length - TOP_UNITS) : 0,
      });
    }
    return out;
  }
}
