import { describe, expect, it, vi } from 'vitest';
import { activeTag, addTags, countTags, hasTag } from '@/units/tags';
import { loadTags, updateTags } from '@/units/tags-api';

describe('машины шошго', () => {
  it('тоолно: том, жижиг үсэг нэг шошго, цагаан толгойгоор', () => {
    const units = [{ tags: ['Уурхай', 'Түрээс 10'] }, { tags: ['уурхай', 'Түрээс 2'] }, {}];
    expect(countTags(units)).toEqual([
      { tag: 'Түрээс 2', units: 1 },
      { tag: 'Түрээс 10', units: 1 },
      { tag: 'Уурхай', units: 2 },
    ]);
    expect(hasTag(['Уурхай'], 'УУРХАЙ')).toBe(true);
    expect(hasTag(undefined, 'x')).toBe(false);
    // Сүүлчийн машинаас хасагдсан шошгоор шүүсэн хэвээр үлдэхгүй.
    expect(activeTag(countTags(units), 'УУРХАЙ')).toBe('Уурхай');
    expect(activeTag(countTags(units), 'Хуучин')).toBe('');
    expect(activeTag([], '')).toBe('');
  });

  it('нэмэх: зай, таслал, давхардал, байгаа бичлэг, хязгаар', () => {
    const known = [{ tag: 'Хөргүүртэй', units: 3 }];
    expect(addTags(['Уурхай'], ' хөргүүртэй ;уурхай,,  Шинэ   машин ', known)).toEqual({
      tags: ['Уурхай', 'Хөргүүртэй', 'Шинэ машин'],
    });
    expect(addTags([], 'а'.repeat(31), [])).toEqual({ tags: [], error: '30 тэмдэгтээс ихгүй' });
    const many = Array.from({ length: 11 }, (_, i) => `t${String(i)}`).join(',');
    const full = addTags([], many, []);
    expect(full.tags).toHaveLength(10);
    expect(full.error).toBe('Хамгийн ихдээ 10 шошго');
  });

  it('API: санал алдаатай бол хоосон; олон машинд илгээнэ', async () => {
    expect(await loadTags(vi.fn().mockRejectedValue(new Error('x')))).toEqual([]);
    expect(await loadTags(vi.fn().mockResolvedValue(new Response('{}', { status: 403 })))).toEqual([]);
    const post = vi.fn().mockResolvedValue(Response.json({ updated: 2 }));
    expect(await updateTags(['a', 'b'], ['x'], ['y'], post)).toBe(2);
    expect(post.mock.calls[0]?.[0]).toBe('/api/v1/units/tags');
    expect(JSON.parse((post.mock.calls[0]?.[1] as { body: string }).body)).toEqual({
      unit_ids: ['a', 'b'],
      add: ['x'],
      remove: ['y'],
    });
  });
});
