// Платформын ажилтны үүрэг → эрх (ADR-0016, docs/07). Үүрэг нь санд (platform.staff.role), эрхийн жагсаалт нь
// кодонд: үүрэг цөөн, тогтмол; шинэ эрх нэмэхэд код, тест хамт өөрчлөгдөнө.
export const STAFF_ROLES = ['super_admin', 'support', 'finance', 'installer'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export const STAFF_PERMISSIONS = [
  // Танигдаагүй төхөөрөмж (M08): жагсаах, tenant-ийн машинд оноох.
  'unknown_devices.view',
  'unknown_devices.assign',
  // Decode болоогүй / DLQ мессеж (M08).
  'dlq.view',
] as const;
export type StaffPermission = (typeof STAFF_PERMISSIONS)[number];

const ROLE_PERMISSIONS: Record<StaffRole, readonly StaffPermission[]> = {
  super_admin: STAFF_PERMISSIONS,
  support: ['unknown_devices.view', 'unknown_devices.assign', 'dlq.view'],
  // Суурилуулагч харна; оноолтыг дэмжлэг хийнэ (ADR-0016 §6, platform.assign_device ч шалгана).
  installer: ['unknown_devices.view'],
  // Төлбөр, нэхэмжлэл (M09) — эрх нь тэр модультай хамт нэмэгдэнэ.
  finance: [],
};

export function isStaffRole(value: string): value is StaffRole {
  return (STAFF_ROLES as readonly string[]).includes(value);
}

export function permissionsOf(role: StaffRole): StaffPermission[] {
  return [...ROLE_PERMISSIONS[role]];
}
