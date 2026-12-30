// Төхөөрөмжийн загварын сан (`/admin/v1/device-models`, M08/M09). Зөвхөн харна: өөрчлөлт нь migration-аар.
import { z } from 'zod';
import { call } from '@/lib/api';

const Profile = z.object({
  steps: z.array(z.object({ key: z.string(), command: z.string() })).default([]),
  settings: z.array(z.object({ name: z.string(), value: z.string() })).default([]),
  leading_spaces: z.number().optional(),
  factory_password: z.string().optional(),
  confirmed: z.boolean().default(false),
  sources: z.array(z.string()).default([]),
});
const Model = z.object({
  id: z.string(),
  vendor: z.string(),
  name: z.string(),
  protocol: z.string(),
  port: z.number(),
  status: z.enum(['active', 'deprecated']),
  param_names: z.record(z.string(), z.string()),
  commands: z.record(z.string(), z.string()),
  sensor_presets: z.array(z.unknown()),
  config_profile: Profile,
  devices: z.number(),
});
export type DeviceModel = z.infer<typeof Model>;
const List = z.object({ items: z.array(Model) });

export const listModels = async (): Promise<DeviceModel[]> => (await call(List, 'device-models')).items;

export type SetupState = 'confirmed' | 'documented' | 'none';
export const setupState = (m: Pick<DeviceModel, 'config_profile'>): SetupState =>
  m.config_profile.steps.length === 0 ? 'none' : m.config_profile.confirmed ? 'confirmed' : 'documented';
export const SETUP_LABEL: Record<SetupState, string> = {
  confirmed: 'Шалгасан',
  documented: 'Шалгаагүй',
  none: 'Алга',
};

const STEP: Record<string, string> = {
  apn: 'APN',
  server: 'Серверийн хаяг',
  backup: 'Нөөц сервер',
  gprs: 'Дата холболт асаах',
  timezone: 'Цагийн бүс UTC',
  interval: 'Илгээх завсар',
  interval_on: 'Завсар, асаалттай үед',
  interval_off: 'Завсар, унтраалттай үед',
  check: 'Тохиргоо шалгах',
};
const COMMAND: Record<string, string> = {
  location: 'Байршил асуух',
  info: 'Төлөв асуух',
  version: 'Хувилбар асуух',
  reboot: 'Дахин асаах',
};
export const stepLabel = (key: string): string => STEP[key] ?? key;
export const commandLabel = (key: string): string => COMMAND[key] ?? key;

/** AVL ID нь тоо: «16» «2»-ын дараа. */
export const sortedParams = (names: Record<string, string>): [string, string][] =>
  Object.entries(names).toSorted(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }));

/** Эх сурвалжийн сайтын нэр; http(s) биш бол холбоос болгохгүй. */
export function sourceHost(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.hostname.replace(/^www\./, '') : null;
  } catch {
    return null;
  }
}
