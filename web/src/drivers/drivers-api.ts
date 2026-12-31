// Жолооч ба машинд оноолт (M04, `/v1/drivers`, `/v1/driver-assignments`). Харах — `drivers.view`, өөрчлөх — `drivers.manage`.
import { z } from 'zod';
import { call, parse } from '@/geofences/geofence-api';

const Unit = z.object({ id: z.string(), name: z.string(), plate_number: z.string().nullable() });
const Named = z.object({ id: z.string(), name: z.string() });
export const Driver = z.object({
  id: z.string(),
  external_id: z.string().nullable(),
  name: z.string(),
  phone: z.string().nullable(),
  licence_number: z.string().nullable(),
  licence_classes: z.array(z.string()),
  licence_expires_on: z.string().nullable(),
  note: z.string().nullable(),
  custom_fields: z.record(z.string(), z.unknown()),
  status: z.enum(['active', 'archived']),
  photo_id: z.string().nullable(),
  group: Named.nullable(),
  /** `unit` null — энэ хэрэглэгчид харагдахгүй машин. */
  assignment: z.object({ id: z.string(), started_at: z.string(), unit: Unit.nullable() }).nullable(),
});
export type Driver = z.infer<typeof Driver>;

export const Assignment = z.object({
  id: z.string(),
  driver: z.object({ id: z.string(), name: z.string(), phone: z.string().nullable(), photo_id: z.string().nullable() }),
  unit: Unit,
  started_at: z.string(),
  ended_at: z.string().nullable(),
  source: z.enum(['manual', 'app']),
});
export type Assignment = z.infer<typeof Assignment>;
const Assigned = Assignment.extend({ replaced: z.array(z.object({ driver: Named, unit: Named })) });
export type Assigned = z.infer<typeof Assigned>;

const page = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item), next_cursor: z.string().nullable() });
const DriverPage = page(Driver);
const AssignmentPage = page(Assignment);

export const EXPIRES_SOON_DAYS = 30;
export type Tab = 'active' | 'free' | 'licence' | 'archived';
const TAB_QUERY: Record<Tab, Record<string, string>> = {
  active: {},
  free: { assigned: 'false' },
  licence: { licence_expires_within: String(EXPIRES_SOON_DAYS) },
  archived: { status: 'archived' },
};

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
const one = (id: string): string => `drivers/${encodeURIComponent(id)}`;

export async function listDrivers(
  tab: Tab,
  q: string,
  after: string | null,
  fetchFn: typeof fetch = fetch,
): Promise<z.infer<typeof DriverPage>> {
  const query = new URLSearchParams({ limit: '100', ...TAB_QUERY[tab] });
  if (q.trim() !== '') query.set('q', q.trim());
  if (after) query.set('after', after);
  return parse(DriverPage, await call(`drivers?${query.toString()}`, {}, fetchFn));
}
export async function getDriver(id: string, fetchFn: typeof fetch = fetch): Promise<Driver> {
  return parse(Driver, await call(one(id), {}, fetchFn));
}
export async function saveDriver(
  id: string | null,
  body: Record<string, unknown>,
  fetchFn: typeof fetch = fetch,
): Promise<Driver> {
  return parse(Driver, await call(id ? one(id) : 'drivers', json(id ? 'PATCH' : 'POST', body), fetchFn));
}
export async function deleteDriver(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(one(id), { method: 'DELETE' }, fetchFn);
}

export const photoUrl = (d: { id: string; photo_id: string | null }): string | null =>
  d.photo_id ? `/api/v1/${one(d.id)}/photo?v=${encodeURIComponent(d.photo_id)}` : null;
/** Удаан сүлжээнд зураг илгээх хугацаа. */
const UPLOAD_TIMEOUT_MS = 60_000;
export async function setPhoto(id: string, jpeg: Blob, fetchFn: typeof fetch = fetch): Promise<void> {
  const init = { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: jpeg };
  await call(`${one(id)}/photo`, init, fetchFn, UPLOAD_TIMEOUT_MS);
}
export async function removePhoto(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(`${one(id)}/photo`, { method: 'DELETE' }, fetchFn);
}

export async function listAssignments(
  filter: { driver?: string; unit?: string; current?: boolean; after?: string | null; limit?: number },
  fetchFn: typeof fetch = fetch,
): Promise<z.infer<typeof AssignmentPage>> {
  const q = new URLSearchParams({ limit: String(filter.limit ?? 20) });
  if (filter.driver) q.set('driver_id', filter.driver);
  if (filter.unit) q.set('unit_id', filter.unit);
  if (filter.current) q.set('current', 'true');
  if (filter.after) q.set('after', filter.after);
  return parse(AssignmentPage, await call(`driver-assignments?${q.toString()}`, {}, fetchFn));
}
/** Одоогийн бүх оноолт, машины id-аар. */
export async function currentByUnit(fetchFn: typeof fetch = fetch): Promise<Map<string, Assignment>> {
  const out = new Map<string, Assignment>();
  let after: string | null = null;
  for (let i = 0; i < 20; i += 1) {
    const p = await listAssignments({ current: true, limit: 500, after }, fetchFn);
    for (const a of p.data) out.set(a.unit.id, a);
    after = p.next_cursor;
    if (!after) break;
  }
  return out;
}
export async function assignDriver(
  body: { driver_id: string; unit_id: string; started_at?: string },
  fetchFn: typeof fetch = fetch,
): Promise<Assigned> {
  return parse(Assigned, await call('driver-assignments', json('POST', body), fetchFn));
}
export async function endAssignment(id: string, fetchFn: typeof fetch = fetch): Promise<Assignment> {
  return parse(Assignment, await call(`driver-assignments/${encodeURIComponent(id)}/end`, json('POST', {}), fetchFn));
}

export interface DriverAccess {
  view: boolean;
  manage: boolean;
  reports: boolean;
  /** «Нэвтрэлтийн түүх»-ийг хардаг хүн. */
  logins: boolean;
  /** Бүлгээр хязгаарлагдсан хэрэглэгч жолоочид заавал өөрийн бүлгээс сонгоно. */
  groupRequired: boolean;
}
export async function loadDriverAccess(fetchFn: typeof fetch = fetch): Promise<DriverAccess> {
  const me = parse(
    z.object({ permissions: z.array(z.string()), unit_access: z.string().optional() }),
    await call('me', {}, fetchFn),
  );
  return {
    view: me.permissions.includes('drivers.view'),
    manage: me.permissions.includes('drivers.manage'),
    reports: me.permissions.includes('reports.view'),
    logins: me.permissions.includes('users.manage') && me.unit_access === 'all',
    groupRequired: me.unit_access === 'groups',
  };
}
