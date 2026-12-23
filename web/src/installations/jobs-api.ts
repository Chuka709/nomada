// Суурилуулалтын ажил (ADR-0023, `/v1/installation-jobs`): `units.configure`.
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';
import { Job } from './job-text';

export * from './job-text';

const Invite = z.object({ token: z.string(), expires_at: z.string() });
export type Invite = z.infer<typeof Invite>;
const Created = z.object({ job: Job, invite: Invite });
const Page = z.object({ data: z.array(Job), next_after: z.string().nullable() });
export interface JobInput {
  installer_name: string;
  installer_phone: string;
  unit_ids: string[];
  new_unit_limit: number;
  /** Бүлгээр хязгаарлагдсан хэрэглэгч шинэ машинтай ажилд заавал сонгоно. */
  new_unit_group_id: string | null;
  note: string | null;
  expires_on: string;
}

const path = (id: string, rest = ''): string => `installation-jobs/${encodeURIComponent(id)}${rest}`;
export const listJobs = async (
  status: 'open' | 'closed',
  after: string | null = null,
  fetchFn: typeof fetch = fetch,
): Promise<z.infer<typeof Page>> =>
  parse(Page, await call(`installation-jobs?status=${status}${after ? `&after=${after}` : ''}`, {}, fetchFn));
export const createJob = async (input: JobInput, fetchFn: typeof fetch = fetch): Promise<z.infer<typeof Created>> =>
  parse(Created, await call('installation-jobs', json('POST', input), fetchFn));
export const extendJob = async (id: string, day: string, fetchFn: typeof fetch = fetch): Promise<Job> =>
  parse(Job, await call(path(id), json('PATCH', { expires_on: day }), fetchFn));
export const newInvite = async (id: string, resetPin: boolean, fetchFn: typeof fetch = fetch): Promise<Invite> =>
  parse(Invite, await call(path(id, '/invite'), json('POST', { reset_pin: resetPin }), fetchFn));
export const cancelJob = async (id: string, fetchFn: typeof fetch = fetch): Promise<void> => {
  await call(path(id, '/cancel'), json('POST', {}), fetchFn);
};
