import { afterEach, describe, expect, it, vi } from 'vitest';
import { listRoles } from '@/users/users-api';
import { httpText } from '@/ui/http-text';

const role = (name: string, builtin: string | null) => ({
  id: name,
  name,
  builtin,
  permissions: [],
  users: 0,
  editable: false,
  mfa_required: false,
});
const respond = (data: unknown[]): typeof fetch =>
  vi.fn(() => Promise.resolve(new Response(JSON.stringify({ data }), { status: 200 })));

afterEach(() => vi.restoreAllMocks());

describe('үүргийн нэр', () => {
  it('анхны үүрэг түлхүүрээрээ, өөрийн үүрэг бичсэнээрээ', async () => {
    const roles = await listRoles(
      respond([role('хуучин нэр', 'owner'), role('Ээлжийн ахлах', null), role('Шинэ', 'x')]),
    );
    expect(roles.map((r) => r.name)).toEqual(['Байгууллагын эзэн', 'Ээлжийн ахлах', 'Шинэ']);
  });
});
it('5xx: код биш, юу хийхийг хэлнэ', () => {
  expect(httpText(503)).toBe('Алдаа гарлаа. Дахин оролдоно уу');
  expect(httpText(409)).toBe('HTTP 409');
});
