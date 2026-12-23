// Суурилуулагчийн API (ADR-0023): `/m/install/api/*`, тусдаа нэвтрэлттэй.
import { z } from 'zod';
import { ApiError, call } from '@/api';
import { capabilities } from '@/capabilities';

async function ask<T extends z.ZodType>(schema: T, path: string, body?: unknown): Promise<z.infer<T>> {
  try {
    return await call(schema, path, body, capabilities.installApiBase);
  } catch (err) {
    // PIN-ийг өөр газар шинэчилсэн бол хуучин нэвтрэлт 403 болно: дахин нэвтрэхэд засарна.
    if (err instanceof ApiError && err.kind === 'blocked')
      throw new ApiError('blocked', 'PIN шинэчлэгдсэн эсвэл нэвтрэлт хүчингүй болсон байна');
    throw err;
  }
}

const Profile = z.object({
  login: z.string(),
  consent: z.object({ version: z.string(), accepted_at: z.string().nullable() }),
});
export type InstallerProfile = z.infer<typeof Profile>;
const Invite = z.object({
  name: z.string(),
  login: z.string(),
  organization: z.string(),
  mode: z.enum(['set_pin', 'sign_in']),
});
export type InstallerInvite = z.infer<typeof Invite>;
const Job = z.object({
  id: z.string(),
  organization: z.string(),
  timezone: z.string(),
  note: z.string().nullable(),
  new_unit_limit: z.number(),
  expires_at: z.string(),
  units: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      plate_number: z.string().nullable(),
      type: z.string(),
      has_device: z.boolean(),
    }),
  ),
});
export type InstallerJob = z.infer<typeof Job>;

export const getProfile = (): Promise<InstallerProfile> => ask(Profile, 'install/profile');
export const giveConsent = (version: string): Promise<null> => ask(z.null(), 'install/consent', { version });
export const listJobs = async (): Promise<InstallerJob[]> =>
  (await ask(z.object({ data: z.array(Job) }), 'install/jobs')).data;
export const acceptJob = (token: string): Promise<null> => ask(z.null(), 'install/jobs/accept', { token });
export const checkInvite = (token: string): Promise<InstallerInvite> =>
  ask(Invite, 'installer-activation/check', { token });
export const activate = (token: string, pin: string): Promise<{ login: string }> =>
  ask(z.object({ login: z.string() }), 'installer-activation', { token, pin });
