// Сул зогсолтын түлш, зардал (ADR-0052): «Мото цаг» хүснэгтэд, захиалагчийн оруулсан норм, үнээр. Норм өгөөгүй бол багана нэмэгдэхгүй.
import type { T } from '../i18n/t';
import type { Row, TableDef } from './tables';

const HOUR_MS = 3_600_000;
export interface IdleFuel {
  /** Сул зогсолтод цагт зарцуулах литр. */
  lph: number;
  /** Литрийн үнэ, төгрөг; өгөөгүй бол зөвхөн литр. */
  price: number | null;
}
export const idleFuel = (o: { idle_fuel_lph?: number | null | undefined; fuel_price?: number | null | undefined }): IdleFuel | null =>
  o.idle_fuel_lph ? { lph: o.idle_fuel_lph, price: o.fuel_price ?? null } : null;

/** «Сул зогсолт» баганын дараа. Мэдрэгч нь ашиглагдахгүй машины мөрд тоо зохиохгүй. */
export function withIdleCost(def: TableDef, f: IdleFuel, t: T): { def: TableDef; row: (r: Row) => Row } {
  const at = def.columns.findIndex((c) => c.key === 'idle') + 1;
  const put = <V>(list: readonly V[], add: readonly V[]): V[] => [...list.slice(0, at), ...add, ...list.slice(at)];
  const withPrice = f.price !== null;
  return {
    def: {
      ...def,
      columns: put(def.columns, [
        { key: 'idle_l', label: t('Сул зогсолтын түлш, л'), type: 'value' },
        ...(withPrice ? [{ key: 'idle_cost', label: t('Сул зогсолтын зардал, ₮'), type: 'int' as const }] : []),
      ]),
      sum: [...def.sum, 'idle_l', 'idle_cost'],
    },
    row: (r) => {
      const idle = r[at - 1];
      const litres = typeof idle === 'number' ? (idle / HOUR_MS) * f.lph : null;
      return put(r, [
        litres === null ? null : Math.round(litres * 100) / 100,
        ...(f.price !== null ? [litres === null ? null : Math.round(litres * f.price)] : []),
      ]);
    },
  };
}

export const idleCostText = (f: IdleFuel, t: T): string =>
  `${f.price === null ? t('Сул зогсолтын түлш: цагт {0} л гэж тооцсон.', f.lph) : t('Сул зогсолтын түлш: цагт {0} л, литр нь {1} ₮ гэж тооцсон.', f.lph, f.price)} ${t('Оруулсан нормоор гаргасан ойролцоо дүн, хэмжсэн зарцуулалт биш.')}`;
