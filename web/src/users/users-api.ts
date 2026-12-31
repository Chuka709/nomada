// Хэрэглэгч ба үүрэг (M09): `/v1/users`, `/v1/roles`.
import { localeTag, t } from '@/i18n/t';
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';

/** Эрхийн нэр, тайлбар: үүрэг угсрах дэлгэцийн бүлгээр (docs/07). `orders.perform` нь зөвхөн жолоочийн аппынх. */
export const PERMISSION_GROUPS = [
  {
    title: t('Хяналт'),
    items: [
      { id: 'positions.view', label: t('Одоогийн байршил'), note: t('Газрын зураг, машины төлөв') },
      { id: 'history.view', label: t('Түүх'), note: t('Явсан зам, мессеж') },
      { id: 'reports.view', label: t('Тайлан'), note: t('Үүсгэх, татах, хуваарь гаргах') },
      { id: 'geofences.edit', label: t('Геозон, цэг'), note: t('Зурах, засах, импортлох') },
    ],
  },
  {
    title: t('Машин#олон'),
    items: [
      { id: 'units.configure', label: t('Машины тохиргоо'), note: t('Бүртгэх, төхөөрөмж, бүлэг, талбар') },
      {
        id: 'commands.send',
        label: t('Команд илгээх'),
        note: t('Хөдөлгүүр унтраах зэрэг. Хоёр шатлалт нэвтрэлт зөвлөнө'),
      },
    ],
  },
  {
    title: t('Хүргэлт, жолооч'),
    items: [
      { id: 'orders.manage', label: t('Захиалга, маршрут'), note: t('Нэмэх, хуваарилах') },
      { id: 'drivers.view', label: t('Жолоочийг харах'), note: t('Жагсаалт, утас') },
      { id: 'drivers.manage', label: t('Жолоочийг удирдах'), note: t('Бүртгэх, апп нээж өгөх') },
      { id: 'chat.use', label: t('Чат'), note: t('Жолоочтой бичилцэх') },
    ],
  },
  {
    title: t('Байгууллага'),
    items: [
      { id: 'users.manage', label: t('Хэрэглэгч, үүрэг'), note: t('Урих, эрх олгох. Хоёр шатлалт нэвтрэлт зөвлөнө') },
      { id: 'billing.manage', label: t('Төлбөр'), note: t('Нэхэмжлэл, тариф') },
    ],
  },
] as const;
const LABELS = new Map<string, string>(PERMISSION_GROUPS.flatMap((g) => g.items.map((i) => [i.id, i.label] as const)));
export const permissionsText = (ids: readonly string[]): string => {
  const known = [...LABELS].filter(([id]) => ids.includes(id)).map(([, label]) => label);
  return known.length === LABELS.size ? t('Бүх эрх') : known.join(', ');
};
export const MAX_USER_GROUPS = 50;

/** Анхны үүргийн нэр: санд монголоор, өөрчлөгддөггүй. Байгууллагын өөрийн үүрэг бичсэнээрээ. */
const BUILTIN_NAME: Record<string, string> = {
  owner: t('Байгууллагын эзэн'),
  fleet_manager: t('Паркийн менежер'),
  dispatcher: t('Диспетчер'),
  accountant: t('Нягтлан бодогч'),
  viewer: t('Харах эрхтэй'),
};
const named = <T extends { name: string; builtin: string | null }>(r: T): T => ({
  ...r,
  name: BUILTIN_NAME[r.builtin ?? ''] ?? r.name,
});

const User = z.object({
  id: z.string(),
  email: z.string(),
  display_name: z.string(),
  role: z.object({ id: z.string(), name: z.string(), builtin: z.string().nullable() }).transform(named),
  groups: z.array(z.object({ id: z.string(), name: z.string() })).nullable(),
  status: z.enum(['invited', 'active', 'disabled']),
  invited_at: z.string().nullable(),
  last_seen_at: z.string().nullable(),
  created_at: z.string(),
  self: z.boolean(),
  editable: z.boolean(),
  mfa_required: z.boolean(),
  // Хуучин API-д байхгүй.
  morning_brief: z.boolean().optional(),
});
export type User = z.infer<typeof User>;
const Invited = z.object({ user: User, email_sent: z.boolean() });
export type Invited = z.infer<typeof Invited>;
const Role = z
  .object({
    id: z.string(),
    name: z.string(),
    builtin: z.string().nullable(),
    permissions: z.array(z.string()),
    users: z.number(),
    editable: z.boolean(),
    mfa_required: z.boolean(),
  })
  .transform(named);
export type Role = z.infer<typeof Role>;
export interface UserInput {
  display_name: string;
  role_id: string;
  /** null — бүх машин. */
  group_ids: string[] | null;
}

const user = (id: string, rest = ''): string => `users/${encodeURIComponent(id)}${rest}`;
const role = (id: string): string => `roles/${encodeURIComponent(id)}`;

export async function listUsers(fetchFn: typeof fetch = fetch): Promise<User[]> {
  return parse(z.object({ data: z.array(User) }), await call('users', {}, fetchFn)).data;
}
/** Хоёр шатлалт асаалттай эсэх; `null` — мэдэх боломжгүй байна. */
export async function userMfa(id: string, fetchFn: typeof fetch = fetch): Promise<boolean | null> {
  return parse(z.object({ mfa: z.boolean().nullable() }), await call(user(id), {}, fetchFn)).mfa;
}
export async function inviteUser(
  input: UserInput & { email: string },
  fetchFn: typeof fetch = fetch,
): Promise<Invited> {
  return parse(Invited, await call('users', json('POST', input), fetchFn));
}
export async function updateUser(
  id: string,
  input: Partial<UserInput> & { status?: 'active' | 'disabled'; morning_brief?: boolean },
  fetchFn: typeof fetch = fetch,
): Promise<User> {
  return parse(User, await call(user(id), json('PATCH', input), fetchFn));
}
export async function removeUser(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(user(id), { method: 'DELETE' }, fetchFn);
}
export async function sendUserLink(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(user(id, '/send-link'), json('POST', {}), fetchFn);
}
export async function resetUserMfa(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(user(id, '/reset-mfa'), json('POST', {}), fetchFn);
}
export async function listRoles(fetchFn: typeof fetch = fetch): Promise<Role[]> {
  return parse(z.object({ data: z.array(Role) }), await call('roles', {}, fetchFn)).data;
}
export async function saveRole(
  id: string | null,
  input: { name: string; permissions: string[] },
  fetchFn: typeof fetch = fetch,
): Promise<Role> {
  return parse(
    Role,
    await call(id === null ? 'roles' : role(id), json(id === null ? 'POST' : 'PATCH', input), fetchFn),
  );
}
export async function removeRole(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(role(id), { method: 'DELETE' }, fetchFn);
}
/** Дуудагчийн өөрийн эрх: түүнээс илүүг олгох боломжгүй тул маягтад хаана. */
export async function myPermissions(fetchFn: typeof fetch = fetch): Promise<string[]> {
  return parse(z.object({ permissions: z.array(z.string()) }), await call('me', {}, fetchFn)).permissions;
}

/** Нэр, и-мэйл, үүргээр хайх. */
export function searchUsers(users: readonly User[], q: string): User[] {
  const squash = (s: string) => s.toLocaleLowerCase(localeTag()).replace(/\s+/g, '');
  const needle = squash(q);
  return users.filter((u) => squash(`${u.display_name} ${u.email} ${u.role.name}`).includes(needle));
}
