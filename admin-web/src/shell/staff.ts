import { createContext, useContext } from 'react';
import { z } from 'zod';
import { call } from '@/lib/api';

export const Me = z.object({
  email: z.string(),
  display_name: z.string(),
  role: z.string(),
  permissions: z.array(z.string()),
});
export type Me = z.infer<typeof Me>;
export const loadMe = (): Promise<Me> => call(Me, 'me');

export const ROLE_LABEL: Record<string, string> = {
  super_admin: 'Супер админ',
  support: 'Дэмжлэг',
  finance: 'Санхүү',
  installer: 'Суурилуулагч',
};

export const NAV = [
  { href: '/tenants', label: 'Харилцагч', need: 'tenants.view' },
  { href: '/invoices', label: 'Нэхэмжлэл', need: 'billing.view' },
  { href: '/support', label: 'Дэмжлэг', need: 'support_tickets.manage' },
  { href: '/announcements', label: 'Зарлал', need: 'announcements.manage' },
  { href: '/requests', label: 'Модулийн хүсэлт', need: 'billing.view' },
  { href: '/prices', label: 'Үнэ', need: 'billing.view' },
  { href: '/devices', label: 'Танигдаагүй төхөөрөмж', need: 'unknown_devices.view' },
] as const;

export const StaffContext = createContext<Me | null>(null);
/** Товч харуулах эсэх. Бодит шалгалт админ API, сангийн функцэд. */
export function useCan(permission: string): boolean {
  return useContext(StaffContext)?.permissions.includes(permission) ?? false;
}
