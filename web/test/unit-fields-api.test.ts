import { describe, expect, it, vi } from 'vitest';
import { FieldsError, parseOptions, placeFields, reorder, suggestKey, unitFields } from '@/units/unit-fields-api';
import { customDiff, customPayload, customValues } from '@/units/unit-form';
import type { FieldDef } from '@/units/units-list';

const defs: FieldDef[] = [
  { key: 'company', label: 'Компани', type: 'select', options: ['А'], position: 10 },
  { key: 'phone', label: 'Утас', type: 'text', options: null, position: 20 },
  { key: 'until', label: 'Дуусах', type: 'date', options: null, position: 30 },
];

const ok = (body: unknown, status = 200): Response =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

describe('нэмэлт талбарын тохиргоо', () => {
  it('түлхүүр санал болгох: кирилл → латин, давхардвал дугаар', () => {
    expect(suggestKey('Даатгал дуусах')).toBe('daatgal_duusakh');
    expect(suggestKey('Жолоочийн утас')).toBe('joloochiin_utas');
    expect(suggestKey('2 дахь утас')).toBe('dakh_utas');
    expect(suggestKey('!!!')).toBe('field');
    expect(suggestKey('Утас', ['utas', 'utas_2'])).toBe('utas_3');
    expect(suggestKey('а'.repeat(60))).toHaveLength(40);
  });

  it('сонголтын мөрүүд: хоосон, давхардсаныг хасна', () => {
    expect(parseOptions(' А ХХК \n\nБ ХХК\nА ХХК\n')).toEqual(['А ХХК', 'Б ХХК']);
  });

  it('дараалал солих: бүх түлхүүрийн шинэ дараалал, нэг PUT', async () => {
    expect(reorder(defs, 2, 0)).toEqual(['until', 'company', 'phone']);
    expect(reorder(defs, 0, 1)).toEqual(['phone', 'company', 'until']);
    expect(reorder(defs, 1, 1)).toBeNull();
    expect(reorder(defs, 0, 5)).toBeNull();
    const f = vi.fn<typeof fetch>().mockResolvedValue(ok({ data: defs }));
    await unitFields.saveOrder(['until', 'company', 'phone'], f);
    expect(f).toHaveBeenCalledOnce();
    const [url, init] = f.mock.calls[0] ?? [];
    expect([url, init?.method, init?.body]).toEqual([
      '/api/v1/unit-fields/order',
      'PUT',
      JSON.stringify({ keys: ['until', 'company', 'phone'] }),
    ]);
  });

  it('API: жагсаах, нэмэх (select биш бол options илгээхгүй), засах, устгах', async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(ok({ data: defs }))
      .mockResolvedValueOnce(ok({ ...defs[1], key: 'note' }, 201))
      .mockResolvedValueOnce(ok({ ...defs[0], label: 'Шинэ' }))
      .mockResolvedValueOnce(ok(null, 204));
    expect(await unitFields.list(f)).toHaveLength(3);
    await unitFields.create({ key: 'note', label: 'Тэмдэглэл', type: 'text', options: ['x'], position: 40 }, f);
    await unitFields.update('company', { label: 'Шинэ' }, f);
    await unitFields.remove('until', f);
    const calls = f.mock.calls.map(([url, init]) => [url, init?.method ?? 'GET', init?.body]);
    expect(calls).toEqual([
      ['/api/v1/unit-fields', 'GET', undefined],
      ['/api/v1/unit-fields', 'POST', JSON.stringify({ key: 'note', label: 'Тэмдэглэл', type: 'text', position: 40 })],
      ['/api/v1/unit-fields/company', 'PATCH', JSON.stringify({ label: 'Шинэ' })],
      ['/api/v1/unit-fields/until', 'DELETE', undefined],
    ]);
  });

  it('цэгийн талбар: тусдаа зам', async () => {
    const f = vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(ok({ data: defs })));
    await placeFields.list(f);
    await placeFields.saveOrder(['until'], f);
    expect(f.mock.calls.map(([url]) => url)).toEqual(['/api/v1/place-fields', '/api/v1/place-fields/order']);
  });

  it('утга: төрлөөр хөрвүүлнэ, алдаа талбараар, зөвхөн өөрчлөгдсөн нь', () => {
    const d: FieldDef[] = [...defs, { key: 'n', label: 'Тоо', type: 'number', options: null, position: 40 }];
    const stored = customValues({ company: 'А', n: 2, gone: 'x' }, d);
    expect(stored).toEqual({ company: 'А', phone: '', until: '', n: '2' });
    const next = customPayload({ ...stored, company: '', n: '2,5' }, d);
    expect(next).toEqual({ custom: { company: null, phone: null, until: null, n: 2.5 }, errors: {} });
    expect(customDiff(next.custom, customPayload(stored, d).custom)).toEqual({ company: null, n: 2.5 });
    expect(customDiff(next.custom, null)).toEqual({ n: 2.5 });
    const bad = customPayload({ company: 'Я', until: '2026-13-01', n: 'abc' }, d).errors;
    expect(Object.keys(bad).sort()).toEqual(['company', 'n', 'until']);
  });

  it('API алдаа: серверийн мессеж, 403, сүлжээ', async () => {
    const conflict = vi.fn<typeof fetch>().mockResolvedValue(ok({ detail: 'key давхардсан' }, 409));
    await expect(
      unitFields.create({ key: 'phone', label: 'Утас', type: 'text', options: null, position: 20 }, conflict),
    ).rejects.toMatchObject({
      message: 'key давхардсан',
      status: 409,
    });
    const forbidden = vi.fn<typeof fetch>().mockResolvedValue(ok({}, 403));
    await expect(unitFields.remove('phone', forbidden)).rejects.toMatchObject({ status: 403 });
    const down = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));
    await expect(unitFields.list(down)).rejects.toBeInstanceOf(FieldsError);
  });
});
