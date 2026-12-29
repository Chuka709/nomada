import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/capabilities', () => ({ capabilities: { apiBase: '/m/api' } }));
import { matchUnits, takeOnLogin, unitLabel } from '@/my-unit';

const reply = (status: number, body: unknown) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(Response.json(body, { status }))),
  );
afterEach(() => {
  vi.unstubAllGlobals();
});

it('нэр, дугаар ижил бол нэг удаа; хайлт зай, том жижиг үсэг ялгахгүй', () => {
  const u = { id: '1', name: '2885 ХОТ', plate_number: '2885 ХОТ', current: false, occupied: false };
  expect(unitLabel(u)).toBe('2885 ХОТ');
  const v = { ...u, id: '2', name: 'Камри', plate_number: '6929 УАК' };
  expect(unitLabel(v)).toBe('Камри · 6929 УАК');
  expect(matchUnits([u, v], '6929уак').map((x) => x.id)).toEqual(['2']);
  expect(matchUnits([u, v], '')).toHaveLength(2);
});

describe('нэвтрэхэд автоматаар', () => {
  const free = { unit: null, can_choose_unit: true };
  it('машинтай, сонгох эрхгүй бол асуухгүй', async () => {
    reply(200, { assigned: true });
    expect(await takeOnLogin({ unit: {}, can_choose_unit: true })).toBe(false);
    expect(await takeOnLogin({ unit: null, can_choose_unit: false })).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    expect(await takeOnLogin(free)).toBe(true);
  });
  it('алдаа ажлыг саатуулахгүй; нэвтрэлт дууссан бол дамжуулна', async () => {
    reply(503, {});
    expect(await takeOnLogin(free)).toBe(false);
    reply(401, {});
    await expect(takeOnLogin(free)).rejects.toMatchObject({ kind: 'signed_out' });
  });
});
