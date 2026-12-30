import { describe, expect, it, vi } from 'vitest';
import { type ApiUnit, diffPayload, EMPTY, fromUnit, saveUnit, toPayload, UnitSaveError } from '@/units/unit-form';
import type { FieldDef } from '@/units/units-list';

const defs: FieldDef[] = [
  { key: 'company', label: 'Компани', type: 'select', options: ['А ХХК', 'Б ХХК'], position: 0 },
  { key: 'seats', label: 'Суудал', type: 'number', options: null, position: 1 },
  { key: 'insured', label: 'Даатгалтай', type: 'boolean', options: null, position: 2 },
  { key: 'until', label: 'Дуусах', type: 'date', options: null, position: 3 },
];
const unit: ApiUnit = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Ачааны 12',
  plate_number: '1234 УБА',
  vin: null,
  type: 'truck',
  icon: null,
  color: 'red',
  ignition_sensor: 'connected',
  make: 'Howo',
  model: null,
  year: 2019,
  fuel_type: 'diesel',
  capacity_kg: 25000,
  stop_min_minutes: 5,
  stop_speed_kmh: 3,
  custom_fields: { company: 'А ХХК', insured: true },
  group_ids: ['g2', 'g1'],
  tags: ['Уурхай'],
};

describe('машины маягт', () => {
  it('шошго: өөрчилбөл бүтнээр, шинэ машинд хоосныг илгээхгүй', () => {
    const values = fromUnit(unit, defs);
    const base = toPayload(values, defs);
    const next = toPayload({ ...values, tags: [] }, defs);
    const fresh = toPayload({ ...EMPTY, name: 'x' }, []);
    if (!base.ok || !next.ok || !fresh.ok) throw new Error('payload');
    expect(diffPayload(base.body, base.body)).toBeNull();
    expect(diffPayload(next.body, base.body)).toEqual({ tags: [] });
    expect(diffPayload(fresh.body, null)).not.toHaveProperty('tags');
  });
  it('аялал, зогсолтын босго: бүхэл тоо, хязгаар; өөрчилснийг л илгээнэ', () => {
    const values = fromUnit(unit, defs);
    const base = toPayload(values, defs);
    const next = toPayload({ ...values, stop_min_minutes: ' 15 ' }, defs);
    if (!base.ok || !next.ok) throw new Error('payload');
    expect(diffPayload(next.body, base.body)).toEqual({ stop_min_minutes: 15 });
    for (const bad of ['', '0', '2.5', '121', 'x']) {
      const p = toPayload({ ...values, stop_min_minutes: bad }, defs);
      expect(p.ok ? null : p.errors.stop_min_minutes, bad).toBe('1–120 хоорондох бүхэл тоо');
    }
    const speed = toPayload({ ...values, stop_speed_kmh: '11' }, defs);
    expect(speed.ok ? null : speed.errors.stop_speed_kmh).toBe('1–10 хоорондох бүхэл тоо');
  });

  it('шинэ: хоосон утгыг илгээхгүй, тоог хөрвүүлнэ (тонн → кг, он)', () => {
    const p = toPayload(
      { ...EMPTY, name: '  Экскаватор 3 ', year: '2016', capacity_t: '31,6', custom: { seats: '2', insured: 'false' } },
      defs,
    );
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(diffPayload(p.body, null)).toEqual({
      name: 'Экскаватор 3',
      type: 'car',
      ignition_sensor: 'connected',
      year: 2016,
      capacity_kg: 31600,
      stop_min_minutes: 5,
      stop_speed_kmh: 3,
      custom_fields: { seats: 2, insured: false },
    });
  });

  it('буруу утга бүрт талбарын мессеж', () => {
    const p = toPayload(
      {
        ...EMPTY,
        name: ' ',
        year: '1800',
        capacity_t: 'x',
        vin: 'A'.repeat(18),
        custom: { company: 'В ХХК', seats: 'олон', until: '2026-02-30x' },
      },
      defs,
    );
    expect(p.ok).toBe(false);
    if (p.ok) return;
    expect(Object.keys(p.errors).sort()).toEqual(
      ['capacity_t', 'custom.company', 'custom.seats', 'custom.until', 'name', 'vin', 'year'].sort(),
    );
  });

  it('засах: зөвхөн өөрчлөгдсөнийг; хоосолсныг null; өөрчлөлтгүй бол null', () => {
    const values = fromUnit(unit, defs);
    expect(values.capacity_t).toBe('25');
    expect(values.custom).toEqual({ company: 'А ХХК', seats: '', insured: 'true', until: '' });
    const base = toPayload(values, defs);
    if (!base.ok) throw new Error('base');
    expect(diffPayload(base.body, base.body)).toBeNull();

    const next = toPayload(
      { ...values, plate_number: '', color: 'blue', custom: { ...values.custom, company: '' } },
      defs,
    );
    if (!next.ok) throw new Error('next');
    expect(diffPayload(next.body, base.body)).toEqual({
      plate_number: null,
      color: 'blue',
      custom_fields: { company: null },
    });
  });

  it('засах: хуучин (хасагдсан) сонголттой машин — анхны утга хөрвөж, хоосолсон талбар null-аар явна', () => {
    const values = fromUnit({ ...unit, custom_fields: { company: 'Хуучин ХХК' } }, defs);
    expect(toPayload(values, defs).ok).toBe(false);
    const base = toPayload(values, defs, true);
    if (!base.ok) throw new Error('base');
    const next = toPayload({ ...values, plate_number: '', custom: { ...values.custom, company: '' } }, defs);
    if (!next.ok) throw new Error('next');
    expect(diffPayload(next.body, base.body)).toEqual({ plate_number: null, custom_fields: { company: null } });
  });

  it('бүлэг: агуулгаар харьцуулна (дараалал хамаагүй); шинэ машинд хоосон бол илгээхгүй; 20-оос олон → алдаа', () => {
    const values = fromUnit(unit, defs);
    const base = toPayload(values, defs);
    if (!base.ok) throw new Error('base');
    const same = toPayload({ ...values, groups: ['g1', 'g2'] }, defs);
    if (!same.ok) throw new Error('same');
    expect(diffPayload(same.body, base.body)).toBeNull();
    const next = toPayload({ ...values, groups: ['g3'] }, defs);
    if (!next.ok) throw new Error('next');
    expect(diffPayload(next.body, base.body)).toEqual({ group_ids: ['g3'] });

    const fresh = toPayload({ ...EMPTY, name: 'x' }, []);
    if (!fresh.ok) throw new Error('fresh');
    expect(diffPayload(fresh.body, null)).toEqual({
      name: 'x',
      type: 'car',
      ignition_sensor: 'connected',
      stop_min_minutes: 5,
      stop_speed_kmh: 3,
    });
    const many = toPayload({ ...EMPTY, name: 'x', groups: Array.from({ length: 21 }, (_, i) => `g${String(i)}`) }, []);
    expect(many.ok ? null : many.errors.groups).toBe('Хамгийн ихдээ 20 бүлэг');
  });

  it('хадгалах: шинэ → POST, засах → PATCH; API-ийн алдааны текстийг харуулна', async () => {
    const ok = vi.fn<typeof fetch>(() => Promise.resolve(new Response(JSON.stringify(unit), { status: 200 })));
    await saveUnit(null, { name: 'x' }, ok);
    expect(ok.mock.calls[0]?.[0]).toBe('/api/v1/units');
    expect(ok.mock.calls[0]?.[1]?.method).toBe('POST');
    await saveUnit(unit.id, { name: 'x' }, ok);
    expect(ok.mock.calls[1]?.[0]).toBe(`/api/v1/units/${unit.id}`);
    expect(ok.mock.calls[1]?.[1]?.method).toBe('PATCH');

    const conflict = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(JSON.stringify({ message: 'Байгууллагын машины хязгаарт хүрсэн' }), { status: 409 }),
      ),
    );
    await expect(saveUnit(null, { name: 'x' }, conflict)).rejects.toEqual(
      new UnitSaveError('Байгууллагын машины хязгаарт хүрсэн', 409),
    );
    // API-ийн problem+json — `detail` (өмнө нь «HTTP 400» гэж харагддаг байсан).
    const bad = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(JSON.stringify({ status: 400, detail: 'group_ids: эрхгүй бүлэг' }), { status: 400 }),
      ),
    );
    await expect(saveUnit(unit.id, { name: 'x' }, bad)).rejects.toEqual(
      new UnitSaveError('group_ids: эрхгүй бүлэг', 400),
    );
  });
});
