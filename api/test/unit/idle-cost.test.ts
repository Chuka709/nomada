// Сул зогсолтын зардал (ADR-0052).
import { describe, expect, it } from 'vitest';
import { MN } from '../../src/i18n/t';
import { Selection } from '../../src/reports/order';
import { idleCostText, idleFuel, withIdleCost } from '../../src/reports/idle-cost';
import { type Row, tableDefs, Totals } from '../../src/reports/tables';

const def = tableDefs(MN).engine_hours;
const H = 3_600_000;
const row = (idle: number | null): Row => ['А', null, '2026-12-14', 1, 2, idle, 0, idle, 1, null];

describe('withIdleCost', () => {
  it('литр, төгрөг нь «Сул зогсолт»-ын дараа; нийт нь мөрүүдийн нийлбэр', () => {
    const c = withIdleCost(def, { lph: 1.5, price: 3333 }, MN);
    expect(c.def.columns.map((x) => x.key).slice(6, 11)).toEqual(['moving', 'idle', 'idle_l', 'idle_cost', 'starts']);
    const rows = [row(H / 3), row(2 * H + H / 3)].map(c.row);
    expect(rows.map((r) => r.slice(7, 11))).toEqual([[H / 3, 0.5, 1667, 1], [2 * H + H / 3, 3.5, 11666, 1]]);
    const totals = new Totals(c.def);
    rows.forEach((r) => { totals.add(r); });
    expect(totals.row()?.slice(8, 10)).toEqual([4, 13_333]);
  });
  it('үнэгүй бол зөвхөн литр; мэдрэгчгүй машинд хоосон; нормгүй бол огт тооцохгүй', () => {
    const c = withIdleCost(def, { lph: 2, price: null }, MN);
    expect(c.def.columns).toHaveLength(def.columns.length + 1);
    expect(c.row(row(null)).slice(7, 10)).toEqual([null, null, 1]);
    expect(idleFuel({})).toBeNull();
    expect(idleFuel({ fuel_price: 3000 })).toBeNull();
    expect(idleCostText({ lph: 2, price: 3000 }, MN)).toContain('цагт 2 л, литр нь 3000 ₮');
  });
  it('хязгаар', () => {
    const ok = (o: object): boolean => Selection.safeParse({ tables: ['engine_hours'], scope: { all: true }, ...o }).success;
    expect([{}, { idle_fuel_lph: 1.2, fuel_price: 3200 }, { idle_fuel_lph: null }].map(ok)).toEqual([true, true, true]);
    expect([{ idle_fuel_lph: 0 }, { idle_fuel_lph: 101 }, { fuel_price: -1 }, { idle_fuel_lph: '2' }].map(ok)).toEqual([false, false, false, false]);
  });
});
