import { describe, expect, it, vi } from 'vitest';
import { choiceText, setAppUnits } from '@/drivers/app-units-api';

const unit = (name: string) => ({ id: name, name, plate_number: null });

describe('аппаас сонгох машин', () => {
  it('тайлбар: хоосон, цөөн, олон, харагдахгүй', () => {
    expect(choiceText({ data: [], hidden: 0 }).title).toBe('Машинаа сонгох эрхгүй');
    expect(choiceText({ data: [unit('A')], hidden: 0 })).toEqual({ title: '1 машинаас сонгоно', detail: 'A' });
    expect(choiceText({ data: ['A', 'B', 'C', 'D'].map(unit), hidden: 1 }).detail).toBe('A, B, C, бусад 2');
    expect(choiceText({ data: [], hidden: 2 }).detail).toBe('Өөр бүлгийн машин');
  });
  it('жагсаалтыг бүтнээр нь илгээнэ', async () => {
    const f = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ data: [], hidden: 0 })));
    await setAppUnits('d1', ['u1'], f);
    expect(f.mock.calls[0]?.[0]).toContain('drivers/d1/app-units');
    expect(f.mock.calls[0]?.[1]).toMatchObject({ method: 'PUT', body: '{"unit_ids":["u1"]}' });
  });
});
