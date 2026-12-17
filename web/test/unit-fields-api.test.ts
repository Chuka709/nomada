import { describe, expect, it, vi } from 'vitest';
import {
  createField,
  deleteField,
  FieldsError,
  listFields,
  parseOptions,
  reorder,
  suggestKey,
  updateField,
} from '@/units/unit-fields-api';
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

  it('дараалал солих: зөвхөн байрлал нь өөрчлөгдсөнийг буцаана', () => {
    expect(reorder(defs, 2, 0)).toEqual([
      { key: 'until', position: 10 },
      { key: 'company', position: 20 },
      { key: 'phone', position: 30 },
    ]);
    expect(reorder(defs, 0, 1)).toEqual([
      { key: 'phone', position: 10 },
      { key: 'company', position: 20 },
    ]);
    expect(reorder(defs, 1, 1)).toEqual([]);
    expect(reorder(defs, 0, 5)).toEqual([]);
  });

  it('API: жагсаах, нэмэх (select биш бол options илгээхгүй), засах, устгах', async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(ok({ data: defs }))
      .mockResolvedValueOnce(ok({ ...defs[1], key: 'note' }, 201))
      .mockResolvedValueOnce(ok({ ...defs[0], label: 'Шинэ' }))
      .mockResolvedValueOnce(ok(null, 204));
    expect(await listFields(f)).toHaveLength(3);
    await createField({ key: 'note', label: 'Тэмдэглэл', type: 'text', options: ['x'], position: 40 }, f);
    await updateField('company', { label: 'Шинэ' }, f);
    await deleteField('until', f);
    const calls = f.mock.calls.map(([url, init]) => [url, init?.method ?? 'GET', init?.body]);
    expect(calls).toEqual([
      ['/api/v1/unit-fields', 'GET', undefined],
      ['/api/v1/unit-fields', 'POST', JSON.stringify({ key: 'note', label: 'Тэмдэглэл', type: 'text', position: 40 })],
      ['/api/v1/unit-fields/company', 'PATCH', JSON.stringify({ label: 'Шинэ' })],
      ['/api/v1/unit-fields/until', 'DELETE', undefined],
    ]);
  });

  it('API алдаа: серверийн мессеж, 403, сүлжээ', async () => {
    const conflict = vi.fn<typeof fetch>().mockResolvedValue(ok({ detail: 'key давхардсан' }, 409));
    await expect(
      createField({ key: 'phone', label: 'Утас', type: 'text', options: null, position: 20 }, conflict),
    ).rejects.toMatchObject({
      message: 'key давхардсан',
      status: 409,
    });
    const forbidden = vi.fn<typeof fetch>().mockResolvedValue(ok({}, 403));
    await expect(deleteField('phone', forbidden)).rejects.toMatchObject({ status: 403 });
    const down = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));
    await expect(listFields(down)).rejects.toBeInstanceOf(FieldsError);
  });
});
