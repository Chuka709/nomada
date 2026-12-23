// Анхны үүргүүд ба эрхийн каталог (docs/07 «Эрхийн загвар»). Сангийн `app.permission` domain-тэй
// (db/postgres/migrations/…_users_rbac_acl.sql) яг ижил байх ёстой — integration тест шалгана.
// Tenant үүсгэхэд (seed, дараа нь платформын админ) эдгээрийг tenant бүрт хуулна.

export const PERMISSIONS = [
  'positions.view',
  'history.view',
  'reports.view',
  'geofences.edit',
  'units.configure',
  'commands.send',
  'orders.manage',
  'orders.perform',
  'drivers.view',
  'drivers.manage',
  'chat.use',
  'users.manage',
  'billing.manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export type BuiltinRole = 'owner' | 'fleet_manager' | 'dispatcher' | 'accountant' | 'viewer' | 'driver';

export interface BuiltinRoleDef {
  key: BuiltinRole;
  name: string;
  permissions: readonly Permission[];
}

// «Тохируулбал» (паркийн менежерийн команд), жолоочийн «өөрийн машин/даалгавар» нь tenant-ийн тохиргоо ба ACL-ээр.
export const BUILTIN_ROLES: readonly BuiltinRoleDef[] = [
  { key: 'owner', name: 'Байгууллагын эзэн', permissions: PERMISSIONS },
  {
    key: 'fleet_manager',
    name: 'Паркийн менежер',
    permissions: ['positions.view', 'history.view', 'reports.view', 'geofences.edit', 'units.configure', 'orders.manage',
      'drivers.view', 'drivers.manage', 'chat.use'],
  },
  {
    key: 'dispatcher',
    name: 'Диспетчер',
    permissions: ['positions.view', 'history.view', 'reports.view', 'geofences.edit', 'orders.manage', 'drivers.view',
      'drivers.manage', 'chat.use'],
  },
  { key: 'accountant', name: 'Нягтлан бодогч', permissions: ['reports.view', 'billing.manage'] },
  { key: 'viewer', name: 'Харах эрхтэй', permissions: ['positions.view', 'history.view', 'reports.view'] },
  { key: 'driver', name: 'Жолооч', permissions: ['positions.view', 'orders.perform'] },
];
