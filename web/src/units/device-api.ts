// Машины GPS төхөөрөмж: суурилуулах, солих, засах, салгах (M08, `/v1/units/{id}/devices`).
import { t } from '@/i18n/t';
import { z } from 'zod';
import { call, GeofencesError, json, parse } from '@/geofences/geofence-api';
import type { DeviceModel } from './import-api';
import { lastSeenMs, UnitState } from './unit-state';

export const Device = z.object({
  id: z.string(),
  device_identifier: z.string(),
  protocol: z.string(),
  model: z.string().nullable(),
  model_id: z.string().nullable(),
  sim_phone: z.string().nullable(),
  sim_iccid: z.string().nullable(),
  sim_operator: z.string().nullable(),
  installed_at: z.string(),
  removed_at: z.string().nullable(),
});
export type Device = z.infer<typeof Device>;
const DeviceList = z.object({ data: z.array(Device), timezone: z.string() });
export type DeviceList = z.infer<typeof DeviceList>;

const path = (unitId: string, deviceId?: string): string =>
  `units/${encodeURIComponent(unitId)}/devices${deviceId ? `/${encodeURIComponent(deviceId)}` : ''}`;

export const listDevices = async (unitId: string, fetchFn: typeof fetch = fetch): Promise<DeviceList> =>
  parse(DeviceList, await call(path(unitId), {}, fetchFn));

/** Байршил харах эрхгүй бол `null`: холболтыг харуулахгүй, бусад нь ажиллана. */
export async function getState(unitId: string, fetchFn: typeof fetch = fetch): Promise<UnitState | null> {
  try {
    return parse(UnitState, await call(`units/${encodeURIComponent(unitId)}/state`, {}, fetchFn));
  } catch (err) {
    if (err instanceof GeofencesError && err.status === 403) return null;
    throw err;
  }
}

export interface DeviceValues {
  imei: string;
  /** Загварын сангийн id; хоосон бол сонгоогүй. */
  model: string;
  phone: string;
  iccid: string;
  operator: string;
}
export type DeviceErrors = Partial<Record<keyof DeviceValues, string>>;
export const EMPTY_DEVICE: DeviceValues = { imei: '', model: '', phone: '', iccid: '', operator: '' };
export const fromDevice = (d: Device): DeviceValues => ({
  imei: d.device_identifier,
  model: d.model_id ?? '',
  phone: d.sim_phone ?? '',
  iccid: d.sim_iccid ?? '',
  operator: d.sim_operator ?? '',
});

type Parsed = { ok: true; body: Record<string, string | null> } | { ok: false; errors: DeviceErrors };

/** Шинээр суурилуулах (`old` байвал түүнийг солих) хүсэлтийн бие. */
export function toInstall(v: DeviceValues, old: Device | null): Parsed {
  const errors: DeviceErrors = {};
  const imei = v.imei.replace(/\s/g, '');
  if (!imei) errors.imei = t('IMEI-г оруулна уу');
  else if (!/^[0-9A-Za-z_-]{4,32}$/.test(imei)) errors.imei = t('Зөвхөн тоо, латин үсэг, - ба _; 4–32 тэмдэгт');
  else if (imei === old?.device_identifier) errors.imei = t('Энэ төхөөрөмж одоо суурилуулсан байна');
  if (!v.model) errors.model = t('Загварыг сонгоно уу');
  const sim = simOf(v, errors);
  if (Object.values(errors).some(Boolean)) return { ok: false, errors };
  const body: Record<string, string | null> = { device_identifier: imei, model_id: v.model };
  for (const [k, x] of Object.entries(sim)) if (x !== null) body[k] = x;
  return { ok: true, body };
}

/** Зөвхөн өөрчилсөн талбар; юу ч өөрчлөөгүй бол хоосон бие. */
export function toUpdate(v: DeviceValues, d: Device, models: readonly DeviceModel[]): Parsed {
  const errors: DeviceErrors = {};
  const sim = simOf(v, errors);
  if (Object.values(errors).some(Boolean)) return { ok: false, errors };
  const body: Record<string, string | null> = {};
  for (const k of ['sim_phone', 'sim_iccid', 'sim_operator'] as const) if (sim[k] !== d[k]) body[k] = sim[k];
  const model = models.find((m) => m.id === v.model);
  if (model && model.id !== d.model_id) {
    body.model_id = model.id;
    // Чөлөөт нэр нь хуучин загвараараа үлдэхгүй.
    body.model = model.name;
  }
  return { ok: true, body };
}

function simOf(v: DeviceValues, errors: DeviceErrors) {
  const phone = v.phone.replace(/[\s-]/g, '');
  const iccid = v.iccid.replace(/\s/g, '').toUpperCase();
  const operator = v.operator.trim();
  if (phone && !/^\+?[0-9]{6,15}$/.test(phone)) errors.phone = t('Утасны дугаар буруу: 6–15 орон');
  if (iccid && !/^89[0-9]{16,20}F?$/.test(iccid)) errors.iccid = t('89-өөр эхэлсэн 18–22 орон байна');
  if (operator.length > 50) errors.operator = t('50 тэмдэгтээс ихгүй');
  return { sim_phone: phone || null, sim_iccid: iccid || null, sim_operator: operator || null };
}

/** 15 оронтой IMEI-ийн сүүлийн орон шалгах тоо (Luhn). Буруу бол бичилтийн алдаа байх магадлалтай. */
export function suspiciousImei(raw: string): boolean {
  const s = raw.replace(/\s/g, '');
  if (!/^[0-9]{15}$/.test(s)) return false;
  let sum = 0;
  for (let i = 0; i < 15; i++) {
    const d = Number(s[i]) * (i % 2 === 1 ? 2 : 1);
    sum += d > 9 ? d - 9 : d;
  }
  return sum % 10 !== 0;
}

export const installDevice = async (
  unitId: string,
  body: Record<string, string | null>,
  replace: boolean,
  fetchFn: typeof fetch = fetch,
): Promise<Device> => parse(Device, await call(path(unitId), json('POST', { ...body, replace }), fetchFn));
export const updateDevice = async (
  unitId: string,
  id: string,
  body: Record<string, string | null>,
  fetchFn: typeof fetch = fetch,
): Promise<Device> => parse(Device, await call(path(unitId, id), json('PATCH', body), fetchFn));
export async function removeDevice(unitId: string, id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(path(unitId, id), { method: 'DELETE' }, fetchFn);
}

export type Link = { kind: 'waiting' } | { kind: 'online' | 'offline'; lastMs: number };
/** Gateway шинэ бүртгэлийг авах хооронд хуучин төхөөрөмжийн мессеж орж ирж болно. */
const HANDOVER_MS = 10_000;
/** Суурилуулахаас өмнөх мессеж хуучин төхөөрөмжийнх: шинэ нь холбогдсон гэж үзэхгүй. */
export function linkOf(state: UnitState, device: Device): Link {
  const lastMs = lastSeenMs(state);
  if (lastMs === null || lastMs < Date.parse(device.installed_at) + HANDOVER_MS) return { kind: 'waiting' };
  return { kind: state.connection.status === 'online' ? 'online' : 'offline', lastMs };
}

export function ago(ms: number, nowMs: number): string {
  const min = Math.floor((nowMs - ms) / 60_000);
  if (min < 1) return t('дөнгөж сая');
  if (min < 60) return t('{0} минутын өмнө', String(min));
  if (min < 48 * 60) return t('{0} цагийн өмнө', String(Math.floor(min / 60)));
  return t('{0} өдрийн өмнө', String(Math.floor(min / 1440)));
}

export function modelName(d: Device, models: readonly DeviceModel[]): string {
  const m = models.find((x) => x.id === d.model_id);
  return m ? `${m.vendor} ${m.name}` : (d.model ?? t('Тодорхойгүй ({0})', d.protocol));
}
