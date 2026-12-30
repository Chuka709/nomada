// Платформын ажилтны үүрэг → эрх (ADR-0016, docs/07). Үүрэг нь санд (platform.staff.role), эрхийн жагсаалт нь
// кодонд: үүрэг цөөн, тогтмол; шинэ эрх нэмэхэд код, тест хамт өөрчлөгдөнө.
export const STAFF_ROLES = ['super_admin', 'support', 'finance', 'installer'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export const STAFF_PERMISSIONS = [
  // Танигдаагүй төхөөрөмж (M08): жагсаах, tenant-ийн машинд оноох.
  'unknown_devices.view',
  'unknown_devices.assign',
  // Бүх байгууллагаас төхөөрөмжийг IMEI, SIM-ээр хайх (аудиттай); загварын сан харах (ADR-0045).
  'devices.search',
  'device_models.view',
  // Decode болоогүй / DLQ мессеж (M08).
  'dlq.view',
  // Харилцагч (M09, docs/07): жагсаах; үүсгэх; нэр/unit лимит/төлөв (блоклох).
  'tenants.view',
  'tenants.create',
  'tenants.update',
  // Шинэ харилцагчийн анхны эзнийг урих (platform.invite_owner).
  'tenants.invite_owner',
  // Гэрээ дууссан байгууллагын бүх өгөгдлийг бүрмөсөн устгахыг батлах: зөвхөн super_admin.
  'tenants.purge',
  // Харилцагчийн өмнөөс суурилуулалтын ажил (M10, ADR-0023): машин хайх, ажил үүсгэх, холбоос, сунгах, цуцлах.
  'installations.manage',
  // Байгууллагын бүх өгөгдлийг эзэнд нь татуулах холбоос (M09). Файлыг ажилтан өөрөө татаж чадахгүй.
  'data_exports.send',
  // Харилцагчийн дэмжлэгийн хүсэлт (M09): харах, хариулах, хаах.
  'support_tickets.manage',
  // Системийн зарлал, шинэчлэлийн мэдээ (M09): бичих, нийтлэх, буцаах.
  'announcements.manage',
  // Туршилтын функцийг байгууллагад асаах, унтраах (ADR-0029).
  'flags.manage',
  // Хэрэглэгчээр нэвтэрч харах (ADR-0030): зөвхөн унших, эзэнд харагдах бүртгэлтэй.
  'support_view.start',
  // Модуль ба үнэ (M09, ADR-0024): харах; үнэ, гэрээний үнэ, модуль, хүсэлт шийдэх.
  'billing.view',
  'billing.manage',
] as const;
export type StaffPermission = (typeof STAFF_PERMISSIONS)[number];

const ROLE_PERMISSIONS: Record<StaffRole, readonly StaffPermission[]> = {
  super_admin: STAFF_PERMISSIONS,
  support: ['unknown_devices.view', 'unknown_devices.assign', 'devices.search', 'device_models.view', 'dlq.view', 'tenants.view', 'installations.manage', 'data_exports.send', 'support_tickets.manage', 'announcements.manage', 'flags.manage', 'support_view.start', 'billing.view'],
  // Суурилуулагч харна; оноолтыг дэмжлэг хийнэ (ADR-0016 §6, platform.assign_device ч шалгана).
  installer: ['unknown_devices.view', 'device_models.view'],
  // Төлбөр, нэхэмжлэл (M09): лимит, блоклох (зөөлөн блок — docs/07 төлбөрийн урсгал).
  finance: ['tenants.view', 'tenants.update', 'support_tickets.manage', 'billing.view', 'billing.manage'],
};

export function isStaffRole(value: string): value is StaffRole {
  return (STAFF_ROLES as readonly string[]).includes(value);
}

export function permissionsOf(role: StaffRole): StaffPermission[] {
  return [...ROLE_PERMISSIONS[role]];
}
