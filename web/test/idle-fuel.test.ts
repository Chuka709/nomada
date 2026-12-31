import { expect, it } from 'vitest';
import { idleFuelOf } from '../src/reports/report-format';

it('сул зогсолтын норм, үнэ', () => {
  expect(idleFuelOf('', ' ')).toEqual({ value: {} });
  expect(idleFuelOf('1,5', '3200')).toEqual({ value: { idle_fuel_lph: 1.5, fuel_price: 3200 } });
  expect(idleFuelOf('2', '')).toEqual({ value: { idle_fuel_lph: 2 } });
  for (const [l, p] of [
    ['', '3200'],
    ['0', ''],
    ['101', ''],
    ['x', ''],
    ['2', '0'],
    ['2', '3 200x'],
  ] as const) {
    expect(idleFuelOf(l, p), `${l}|${p}`).toHaveProperty('error');
  }
});
