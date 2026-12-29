// Төхөөрөмжийг тохируулах алхмын бичвэр, команд бэлдэх. Командыг API өгнө (`DeviceSetup`), энд зөвхөн APN-ийг нөхнө.
import { z } from 'zod';
import { call, parse } from '@/geofences/geofence-api';

const Setup = z.object({
  model: z.string(),
  server: z.object({
    host: z.string().nullable(),
    ip: z.string().nullable(),
    backup_host: z.string().nullable(),
    port: z.number(),
  }),
  steps: z.array(z.object({ key: z.string(), command: z.string().nullable() })),
  leading_spaces: z.number(),
  factory_password: z.string().nullable(),
  settings: z.array(z.object({ name: z.string(), value: z.string() })),
  confirmed: z.boolean(),
});
export type DeviceSetup = z.infer<typeof Setup>;
export const getDeviceSetup = async (modelId: string, fetchFn: typeof fetch = fetch): Promise<DeviceSetup> =>
  parse(Setup, await call(`device-models/${encodeURIComponent(modelId)}/setup`, {}, fetchFn));

const TITLES: Record<string, string> = {
  apn: 'SIM-ийн APN',
  server: 'Nomada-гийн серверийн хаяг',
  backup: 'Нөөц сервер',
  gprs: 'Дата холболтыг асаах',
  timezone: 'Цагийг UTC болгох',
  interval: 'Байршил илгээх завсар',
  interval_on: 'Илгээх завсар, асаалттай үед',
  interval_off: 'Илгээх завсар, унтраалттай үед',
  check: 'Тохиргоог буцааж шалгах',
};
/** API шинэ алхам нэмбэл команд нь нэргүй ч харагдана. */
export const stepTitle = (key: string): string => TITLES[key] ?? 'Нэмэлт тохиргоо';

const APN = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,61}[A-Za-z0-9])?$/;
export const validApn = (apn: string): boolean => APN.test(apn.trim());

/** Илгээхэд бэлэн команд. APN дутуу, хаяг тохируулаагүй бол `null`: хагас командыг хуулуулахгүй. */
export function readyCommand(command: string | null, apn: string): string | null {
  if (command === null) return null;
  if (!command.includes('{apn}')) return command;
  return validApn(apn) ? command.replace('{apn}', apn.trim()) : null;
}
