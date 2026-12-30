import { describe, expect, it } from 'vitest';
import { flagState } from '@/flags/flags-api';
import { historyText } from '@/tenants/tenant-text';

const A = { id: 'a', name: 'А' };

describe('туршилтын функц', () => {
  it('төлөв: бүгдэд нээсэн нь байгууллагын тооноос түрүүнд', () => {
    expect(flagState({ everyone: false, tenants: [] })).toBe('Унтраалттай');
    expect(flagState({ everyone: false, tenants: [A] })).toBe('1 байгууллагад');
    expect(flagState({ everyone: true, tenants: [A] })).toBe('Бүгдэд нээлттэй');
  });

  it('түүхэнд нэрээрээ үлдэнэ', () => {
    const h = { object_id: 'languages', before: null, after: { title: 'Англи, орос хэл', everyone: false } };
    expect(historyText({ ...h, action: 'flag.enable' }).title).toBe('Туршилтын функц асаасан: Англи, орос хэл');
    expect(historyText({ ...h, action: 'flag.disable' }).title).toBe('Туршилтын функц унтраасан: Англи, орос хэл');
  });
});
