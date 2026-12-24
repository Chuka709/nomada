// Харилцагчийн өмнөөс суурилуулалтын ажил, машин хайх (`/admin/v1/tenants/:id/*`, ADR-0023).
import { z } from 'zod';
import { Job } from '@/installations/job-text';
import { call } from '@/lib/api';

const Unit = z.object({
  id: z.string(),
  name: z.string(),
  plate_number: z.string().nullable(),
  device_identifier: z.string().nullable(),
});
export type Unit = z.infer<typeof Unit>;
const Invite = z.object({ token: z.string(), expires_at: z.string() });
export type Invite = z.infer<typeof Invite>;
const Page = z.object({ data: z.array(Job), next_after: z.string().nullable() });

const Login = z.object({ id: z.string(), at: z.string(), failure: z.string().nullable(), ip: z.string().nullable() });
export type InstallerLogin = z.infer<typeof Login>;

const path = (tenant: string, rest: string): string => `tenants/${encodeURIComponent(tenant)}/${rest}`;
const job = (tenant: string, id: string, rest = ''): string =>
  path(tenant, `installation-jobs/${encodeURIComponent(id)}${rest}`);

export const searchUnits = async (tenant: string, q: string): Promise<Unit[]> =>
  (await call(z.object({ items: z.array(Unit) }), path(tenant, `units?q=${encodeURIComponent(q)}`))).items;
export const listJobs = (
  tenant: string,
  status: 'open' | 'closed',
  after: string | null,
): Promise<z.infer<typeof Page>> =>
  call(Page, path(tenant, `installation-jobs?status=${status}${after ? `&after=${after}` : ''}`));
export const createJob = (
  tenant: string,
  body: {
    installer_name: string;
    installer_phone: string;
    unit_ids: string[];
    new_unit_limit: number;
    note: string | null;
    expires_on: string;
    reason: string;
  },
): Promise<{ job: Job; invite: Invite }> =>
  call(z.object({ job: Job, invite: Invite }), path(tenant, 'installation-jobs'), { method: 'POST', body });
export const extendJob = (tenant: string, id: string, expires_on: string, reason: string): Promise<Job> =>
  call(Job, job(tenant, id), { method: 'PATCH', body: { expires_on, reason } });
export const newInvite = (tenant: string, id: string, reset_pin: boolean, reason: string): Promise<Invite> =>
  call(Invite, job(tenant, id, '/invite'), { method: 'POST', body: { reset_pin, reason } });
/** Суурилуулагчийн сүүлийн 50 нэвтрэлт, 90 хоног. */
export const listLogins = async (tenant: string, id: string): Promise<InstallerLogin[]> =>
  (await call(z.object({ data: z.array(Login) }), job(tenant, id, '/logins'))).data;
export const cancelJob = async (tenant: string, id: string, reason: string): Promise<void> => {
  await call(z.null(), job(tenant, id, '/cancel'), { method: 'POST', body: { reason } });
};
