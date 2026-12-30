// Суурилуулагчийн API (ADR-0023): `/m/install/api/*`, тусдаа нэвтрэлттэй.
import { z } from 'zod';
import { ApiError, call } from '@/api';
import { capabilities } from '@/capabilities';
import { t } from '@/i18n/t';

async function ask<T extends z.ZodType>(schema: T, path: string, body?: unknown): Promise<z.infer<T>> {
  try {
    return await call(schema, path, body, capabilities.installApiBase);
  } catch (err) {
    // PIN-ийг өөр газар шинэчилсэн бол хуучин нэвтрэлт 403 болно: дахин нэвтрэхэд засарна.
    if (err instanceof ApiError && err.kind === 'blocked')
      throw new ApiError('blocked', t('PIN шинэчлэгдсэн эсвэл нэвтрэлт хүчингүй болсон байна'));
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
  added_units: z.number(),
  expires_at: z.string(),
  units: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      plate_number: z.string().nullable(),
      type: z.string(),
      has_device: z.boolean(),
      state: z.enum(['todo', 'installed', 'finished']),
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

const at = z.string().nullable();
const Checks = z.object({
  since: z.string(),
  checked_at: z.string(),
  connection: z.object({ status: z.enum(['ok', 'waiting']), messages: z.number(), last_at: at }),
  gps: z.object({ status: z.enum(['ok', 'waiting', 'not_sent']), satellites: z.number().nullable() }),
  ignition: z.object({
    status: z.enum(['ok', 'waiting', 'not_sent', 'not_wired']),
    seen_on: z.boolean(),
    seen_off: z.boolean(),
  }),
  power: z.object({ status: z.enum(['ok', 'waiting', 'not_sent']), volts: z.number().nullable() }),
  complete: z.boolean(),
});
export type Checks = z.infer<typeof Checks>;
export const PhotoKinds = z.enum(['placement', 'wiring', 'plate']);
export type PhotoKind = z.infer<typeof PhotoKinds>;
const Unit = z.object({
  id: z.string(),
  name: z.string(),
  plate_number: z.string().nullable(),
  type: z.string(),
  active: z.boolean(),
  device: z
    .object({
      id: z.string(),
      identifier: z.string(),
      model: z.string().nullable(),
      // API-ийн өмнөх хувилбарт байхгүй.
      model_id: z.string().nullable().default(null),
      mine: z.boolean(),
      sim_phone: z.string().nullable(),
      sim_iccid: z.string().nullable(),
      replaced: z.object({ identifier: z.string(), model: z.string().nullable() }).nullable(),
    })
    .nullable(),
  checks: Checks.nullable(),
  photos: z.array(z.object({ id: z.string(), kind: PhotoKinds })),
  note: z.string().nullable(),
  finished_at: at,
});
export type InstallerUnit = z.infer<typeof Unit>;
const Model = z.object({ id: z.string(), vendor: z.string(), name: z.string() });
export type DeviceModel = z.infer<typeof Model>;
export interface NewDevice {
  device_identifier: string;
  model_id: string;
  sim_phone?: string;
  sim_iccid?: string;
  /** Салгахыг нь суурилуулагч баталсан төхөөрөмж. */
  replaces?: string;
}

const jobPath = (job: string): string => `install/jobs/${encodeURIComponent(job)}`;
const unitPath = (job: string, unit: string): string => `${jobPath(job)}/units/${encodeURIComponent(unit)}`;
const photoPath = (job: string, unit: string, id: string): string =>
  `${unitPath(job, unit)}/photos/${encodeURIComponent(id)}`;

export const listModels = async (): Promise<DeviceModel[]> =>
  (await ask(z.object({ data: z.array(Model) }), 'install/models')).data;
const Setup = z.object({
  model: z.string(),
  server: z.object({ host: z.string().nullable(), ip: z.string().nullable(), port: z.number() }),
  steps: z.array(z.object({ key: z.string(), command: z.string().nullable() })),
  leading_spaces: z.number(),
  factory_password: z.string().nullable(),
  confirmed: z.boolean(),
});
export type DeviceSetup = z.infer<typeof Setup>;
export const getSetup = (model: string): Promise<DeviceSetup> =>
  ask(Setup, `install/models/${encodeURIComponent(model)}/setup`);
export const getUnit = (job: string, unit: string): Promise<InstallerUnit> => ask(Unit, unitPath(job, unit));
export const addUnit = async (job: string, plate_number: string, type: string): Promise<string> =>
  (await ask(z.object({ id: z.string() }), `${jobPath(job)}/units`, { plate_number, type })).id;
export const installDevice = (job: string, unit: string, device: NewDevice): Promise<InstallerUnit> =>
  ask(Unit, `${unitPath(job, unit)}/device`, device);
export const removeDevice = (job: string, unit: string): Promise<InstallerUnit> =>
  ask(Unit, `${unitPath(job, unit)}/device/remove`, {});
export const setIgnition = (job: string, unit: string, wired: boolean): Promise<InstallerUnit> =>
  ask(Unit, `${unitPath(job, unit)}/ignition`, { wired });
export const finishUnit = (job: string, unit: string, note: string | null): Promise<InstallerUnit> =>
  ask(Unit, `${unitPath(job, unit)}/finish`, { note });
export const finishJob = (job: string, note: string | null): Promise<null> =>
  ask(z.null(), `${jobPath(job)}/finish`, { note });
export const putPhoto = (job: string, unit: string, id: string, kind: PhotoKind, image: Blob): Promise<null> =>
  ask(z.null(), `${photoPath(job, unit, id)}?kind=${kind}`, image);
export const removePhoto = (job: string, unit: string, id: string): Promise<null> =>
  ask(z.null(), `${photoPath(job, unit, id)}/remove`, {});
export const photoUrl = (job: string, unit: string, id: string): string =>
  `${capabilities.installApiBase}/${photoPath(job, unit, id)}`;
