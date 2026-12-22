import { describe, expect, it } from 'vitest';
import { checkCustomFields, checkValue, CreateFieldBody, type FieldDef } from '../../src/common/custom-fields';

const defs: FieldDef[] = [
  { key: 'driver_phone', label: 'Утас', type: 'text', options: null, position: 0 },
  { key: 'seats', label: 'Суудал', type: 'number', options: null, position: 1 },
  { key: 'insured', label: 'Даатгалтай', type: 'boolean', options: null, position: 2 },
  { key: 'insurance_until', label: 'Даатгал дуусах', type: 'date', options: null, position: 3 },
  { key: 'company', label: 'Компани', type: 'select', options: ['А ХХК', 'Б ХХК'], position: 4 },
];
const def = (k: string): FieldDef => {
  const d = defs.find((x) => x.key === k);
  if (!d) throw new Error(k);
  return d;
};

describe('нэмэлт талбарын утга', () => {
  it('төрөл бүрийн хүчинтэй утга', () => {
    expect(checkValue(def('driver_phone'), '99112233')).toBeNull();
    expect(checkValue(def('seats'), 0)).toBeNull();
    expect(checkValue(def('insured'), false)).toBeNull();
    expect(checkValue(def('insurance_until'), '2027-02-28')).toBeNull();
    expect(checkValue(def('company'), 'Б ХХК')).toBeNull();
  });

  it('буруу утга', () => {
    expect(checkValue(def('driver_phone'), '')).not.toBeNull();
    expect(checkValue(def('driver_phone'), 'x'.repeat(501))).not.toBeNull();
    expect(checkValue(def('seats'), '5')).not.toBeNull();
    expect(checkValue(def('seats'), Number.NaN)).not.toBeNull();
    expect(checkValue(def('insured'), 'true')).not.toBeNull();
    expect(checkValue(def('insurance_until'), '2027-02-30')).not.toBeNull();
    expect(checkValue(def('insurance_until'), '2027-2-3')).not.toBeNull();
    expect(checkValue(def('company'), 'В ХХК')).not.toBeNull();
  });

  it('null — арилгана, текстийг тайрна, тодорхойлогдоогүй түлхүүр — алдаа', () => {
    expect(checkCustomFields(defs, { driver_phone: ' 9911 ', seats: null })).toEqual({
      set: { driver_phone: '9911' },
      remove: ['seats'],
    });
    const bad = checkCustomFields(defs, { color: 'red', seats: 'x' });
    expect('errors' in bad && bad.errors).toHaveLength(2);
  });

  it('тодорхойлолт: select-д сонголт заавал, бусдад хориотой; давхар сонголт хориотой', () => {
    const base = { key: 'k', label: 'K' };
    expect(CreateFieldBody.safeParse({ ...base, type: 'select', options: ['a'] }).success).toBe(true);
    expect(CreateFieldBody.safeParse({ ...base, type: 'select' }).success).toBe(false);
    expect(CreateFieldBody.safeParse({ ...base, type: 'text', options: ['a'] }).success).toBe(false);
    expect(CreateFieldBody.safeParse({ ...base, type: 'select', options: ['a', 'a'] }).success).toBe(false);
    expect(CreateFieldBody.safeParse({ ...base, key: 'Bad Key', type: 'text' }).success).toBe(false);
  });
});
