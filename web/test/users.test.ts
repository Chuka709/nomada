import { describe, expect, it, vi } from 'vitest';
import {
  inviteUser,
  listUsers,
  PERMISSION_GROUPS,
  permissionsText,
  removeUser,
  saveRole,
  searchUsers,
  sendUserLink,
  updateUser,
  type User,
  userMfa,
} from '@/users/users-api';

const USER: User = {
  id: 'u/1',
  email: 'bat@demo.mn',
  display_name: 'Бат Болд',
  role: { id: 'r1', name: 'Диспетчер', builtin: 'dispatcher' },
  groups: null,
  status: 'invited',
  invited_at: '2026-12-23T00:00:00Z',
  last_seen_at: null,
  created_at: '2026-12-23T00:00:00Z',
  self: false,
  editable: true,
  mfa_required: false,
};
const ROLE = {
  id: 'r1',
  name: 'Ахлах',
  builtin: null,
  permissions: ['history.view'],
  users: 0,
  editable: true,
  mfa_required: false,
};
const reply = (body: unknown, status = 200) =>
  vi.fn<typeof fetch>(() => Promise.resolve(new Response(body === null ? null : JSON.stringify(body), { status })));
const sent = (f: ReturnType<typeof reply>) => [f.mock.calls[0]?.[1]?.method, f.mock.calls[0]?.[0]];

describe('хэрэглэгч, үүрэг', () => {
  it('жагсаалт, урих, засах, холбоос, цуцлах', async () => {
    expect(await listUsers(reply({ data: [USER] }))).toEqual([USER]);
    const f = reply({ user: USER, email_sent: false }, 201);
    const input = { email: 'bat@demo.mn', display_name: 'Бат', role_id: 'r1', group_ids: null };
    expect((await inviteUser(input, f)).email_sent).toBe(false);
    expect(JSON.parse(f.mock.calls[0]?.[1]?.body as string)).toEqual(input);
    const p = reply(USER);
    await updateUser('u/1', { status: 'disabled' }, p);
    expect(sent(p)).toEqual(['PATCH', '/api/v1/users/u%2F1']);
    const b = reply({ ...USER, morning_brief: true });
    expect((await updateUser('u/1', { morning_brief: true }, b)).morning_brief).toBe(true);
    expect(JSON.parse(b.mock.calls[0]?.[1]?.body as string)).toEqual({ morning_brief: true });
    const l = reply(null, 204);
    await sendUserLink('u/1', l);
    expect(sent(l)).toEqual(['POST', '/api/v1/users/u%2F1/send-link']);
    const d = reply(null, 204);
    await removeUser('u/1', d);
    expect(sent(d)).toEqual(['DELETE', '/api/v1/users/u%2F1']);
    expect(await userMfa('u/1', reply({ ...USER, mfa: null }))).toBeNull();
  });
  it('үүрэг: шинэ бол POST, байгаа бол PATCH', async () => {
    const [a, b] = [reply(ROLE, 201), reply(ROLE)];
    await saveRole(null, { name: 'Ахлах', permissions: ['history.view'] }, a);
    await saveRole('r1', { name: 'Ахлах', permissions: ['history.view'] }, b);
    expect([sent(a), sent(b)]).toEqual([
      ['POST', '/api/v1/roles'],
      ['PATCH', '/api/v1/roles/r1'],
    ]);
  });
  it('эрхийн текст: бүгд, цөөн, танихгүй нь алгасагдана', () => {
    const all = PERMISSION_GROUPS.flatMap((g) => g.items.map((i) => i.id));
    expect(permissionsText(all)).toBe('Бүх эрх');
    expect(permissionsText(['history.view', 'positions.view', 'шинэ.эрх'])).toBe('Одоогийн байршил, Түүх');
  });
  it('хайлт: нэр, и-мэйл, үүрэг; зай, том жижиг үсэг хамаагүй', () => {
    expect(searchUsers([USER], 'батболд')).toHaveLength(1);
    expect(searchUsers([USER], ' ДИСП')).toHaveLength(1);
    expect(searchUsers([USER], 'DEMO.mn')).toHaveLength(1);
    expect(searchUsers([USER], 'дорж')).toHaveLength(0);
  });
});
