// Машин бүртгэх/засах маягт (M06, дизайн систем: ScreenUnitForm): маягтын утга ↔ API (`POST /v1/units`,
// `PATCH /v1/units/{id}`). Маягт бүх утгыг текстээр хадгална; илгээхдээ API-ийн төрөлд хөрвүүлж шалгана.
// Засахад зөвхөн өөрчлөгдсөн талбарыг (хоосолсныг `null`) илгээнэ — өөр хүний зэрэг хийсэн засварыг дарахгүй.
import { httpText } from '@/ui/http-text';
import { t as tr } from '@/i18n/t';
import { z } from 'zod';
import { REQUEST_TIMEOUT_MS } from './load-states';
import type { FieldDef } from './units-list';

export const UNIT_TYPES = [
  ['car', tr('Суудлын')],
  ['truck', tr('Ачааны')],
  ['bus', tr('Автобус')],
  ['special', tr('Тусгай техник')],
  ['trailer', tr('Чиргүүл')],
  ['motorcycle', tr('Мотоцикл')],
  ['other', tr('Бусад')],
] as const;

export const FUEL_TYPES = ['gasoline', 'diesel', 'lpg', 'cng', 'electric', 'hybrid', 'other'] as const;

export const ApiUnit = z.object({
  id: z.uuid(),
  name: z.string(),
  plate_number: z.string().nullable(),
  vin: z.string().nullable(),
  type: z.string(),
  icon: z.string().nullable(),
  color: z.string().nullable(),
  ignition_sensor: z.enum(['connected', 'none']),
  make: z.string().nullable(),
  model: z.string().nullable(),
  year: z.number().nullable(),
  fuel_type: z.string().nullable(),
  capacity_kg: z.number().nullable(),
  stop_min_minutes: z.number().default(5),
  stop_speed_kmh: z.number().default(3),
  custom_fields: z.record(z.string(), z.unknown()),
  group_ids: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
  created_at: z.string().optional(),
});
export type ApiUnit = z.infer<typeof ApiUnit>;

export interface FormValues {
  name: string;
  plate_number: string;
  vin: string;
  type: string;
  icon: string;
  color: string;
  ignition_sensor: 'connected' | 'none';
  make: string;
  model: string;
  year: string;
  fuel_type: string;
  /** Тонноор (маягтад), API-д кг. */
  capacity_t: string;
  stop_min_minutes: string;
  stop_speed_kmh: string;
  /** Нэмэлт талбар: текст, тоо, огноо, сонголт — мөр; boolean — 'true' | 'false' | ''. */
  custom: Record<string, string>;
  /** Бүлгийн ID (зөвхөн хэрэглэгчид харагдах бүлгүүд — маягт ачаалахад шүүнэ). */
  groups: string[];
  tags: string[];
}

export const EMPTY: FormValues = {
  name: '',
  plate_number: '',
  vin: '',
  type: 'car',
  icon: '',
  color: '',
  ignition_sensor: 'connected',
  make: '',
  model: '',
  year: '',
  fuel_type: '',
  capacity_t: '',
  stop_min_minutes: '5',
  stop_speed_kmh: '3',
  custom: {},
  groups: [],
  tags: [],
};

const str = (v: string | null | undefined): string => v ?? '';

export function fromUnit(u: ApiUnit, defs: readonly FieldDef[]): FormValues {
  const custom = customValues(u.custom_fields, defs);
  return {
    name: u.name,
    plate_number: str(u.plate_number),
    vin: str(u.vin),
    type: u.type,
    icon: str(u.icon),
    color: str(u.color),
    ignition_sensor: u.ignition_sensor,
    make: str(u.make),
    model: str(u.model),
    year: u.year === null ? '' : String(u.year),
    fuel_type: str(u.fuel_type),
    capacity_t: u.capacity_kg === null ? '' : String(u.capacity_kg / 1000),
    stop_min_minutes: String(u.stop_min_minutes),
    stop_speed_kmh: String(u.stop_speed_kmh),
    custom,
    groups: [...u.group_ids],
    tags: [...u.tags],
  };
}

export type Errors = Partial<Record<string, string>>;
/** API-ийн хязгаар (`group_ids` ≤ 20). */
export const MAX_GROUPS = 20;
type Payload = Record<string, unknown>;

/** API-ийн утга → маягтын текст. */
export function customValues(fields: Record<string, unknown>, defs: readonly FieldDef[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of defs) {
    const v = fields[d.key];
    out[d.key] = typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
  }
  return out;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Нэмэлт талбарын текстийг төрлөөр нь хөрвүүлнэ (хоосон → `null`). Алдаа талбарын түлхүүрээр. */
export function customPayload(
  values: Record<string, string>,
  defs: readonly FieldDef[],
): { custom: Record<string, unknown>; errors: Record<string, string> } {
  const custom: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const d of defs) {
    const raw = (values[d.key] ?? '').trim();
    if (raw === '') {
      custom[d.key] = null;
      continue;
    }
    if (d.type === 'number') {
      const n = Number(raw.replace(',', '.'));
      if (!Number.isFinite(n)) errors[d.key] = tr('Тоо оруулна уу');
      custom[d.key] = n;
    } else if (d.type === 'boolean') {
      custom[d.key] = raw === 'true';
    } else {
      if (d.type === 'date' && (!DATE.test(raw) || Number.isNaN(Date.parse(`${raw}T00:00:00Z`)))) {
        errors[d.key] = tr('Огноо буруу');
      } else if (d.type === 'select' && !(d.options ?? []).includes(raw)) errors[d.key] = tr('Жагсаалтаас сонгоно уу');
      else if (d.type === 'text' && raw.length > 500) errors[d.key] = tr('500 тэмдэгтээс ихгүй');
      custom[d.key] = raw;
    }
  }
  return { custom, errors };
}

/** Өөрчлөгдсөн түлхүүрүүд. `prev` байхгүй (шинэ) бол утгатай нь. */
export const customDiff = (
  next: Record<string, unknown>,
  prev: Record<string, unknown> | null,
): Record<string, unknown> =>
  Object.fromEntries(Object.entries(next).filter(([k, v]) => (prev ? (prev[k] ?? null) !== v : v !== null)));

/**
 * Маягтын утгыг API-ийн бие болгоно. Алдаатай бол талбар бүрийн мессеж. `lenient` — засах үеийн анхны утгад: хуучин
 * (одоо хүчингүй) утгатай ч хөрвүүлнэ, эс бөгөөс өөрчлөлтийн diff буруу болно.
 */
export function toPayload(
  v: FormValues,
  defs: readonly FieldDef[],
  lenient = false,
): { ok: true; body: Payload } | { ok: false; errors: Errors } {
  const errors: Errors = {};
  const t = (s: string): string | null => (s.trim() === '' ? null : s.trim());
  const name = v.name.trim();
  if (name === '') errors.name = tr('Нэр оруулна уу');
  else if (name.length > 200) errors.name = tr('200 тэмдэгтээс ихгүй');
  const plate = t(v.plate_number);
  if (plate && plate.length > 20) errors.plate_number = tr('20 тэмдэгтээс ихгүй');
  const vin = t(v.vin)?.toUpperCase() ?? null;
  if (vin && vin.length > 17) errors.vin = tr('17 тэмдэгтээс ихгүй');
  for (const k of ['make', 'model'] as const) {
    const s = t(v[k]);
    if (s && s.length > 64) errors[k] = tr('64 тэмдэгтээс ихгүй');
  }
  let year: number | null = null;
  if (t(v.year)) {
    year = Number(v.year.trim());
    if (!Number.isInteger(year) || year < 1950 || year > 2100) errors.year = tr('1950–2100 хоорондох он');
  }
  let capacity: number | null = null;
  if (t(v.capacity_t)) {
    const tons = Number(v.capacity_t.trim().replace(',', '.'));
    capacity = Math.round(tons * 1000);
    if (!Number.isFinite(tons) || capacity < 0 || capacity > 200_000) errors.capacity_t = tr('0–200 тонн');
  }
  const whole = (k: 'stop_min_minutes' | 'stop_speed_kmh', max: number): number => {
    const n = v[k].trim() === '' ? Number.NaN : Number(v[k].trim());
    if (!Number.isInteger(n) || n < 1 || n > max) errors[k] = tr('1–{0} хоорондох бүхэл тоо', String(max));
    return n;
  };
  const stopMin = whole('stop_min_minutes', 120);
  const stopSpeed = whole('stop_speed_kmh', 10);
  if (v.groups.length > MAX_GROUPS) errors.groups = tr('Хамгийн ихдээ {0} бүлэг', String(MAX_GROUPS));
  const { custom, errors: customErrors } = customPayload(v.custom, defs);
  for (const [k, message] of Object.entries(customErrors)) errors[`custom.${k}`] = message;
  if (!lenient && Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    body: {
      name,
      plate_number: plate,
      vin,
      type: v.type,
      icon: t(v.icon),
      color: t(v.color),
      ignition_sensor: v.ignition_sensor,
      make: t(v.make),
      model: t(v.model),
      year,
      fuel_type: t(v.fuel_type),
      capacity_kg: capacity,
      stop_min_minutes: stopMin,
      stop_speed_kmh: stopSpeed,
      custom_fields: custom,
      group_ids: [...new Set(v.groups)].sort(),
      tags: v.tags,
    },
  };
}

/**
 * Шинээр үүсгэхэд: хоосон (null) утгуудыг хасна. Засахад: анхны утгаас өөрчлөгдсөнийг л. Өөрчлөлтгүй бол null.
 */
export function diffPayload(next: Payload, prev: Payload | null): Payload | null {
  const out: Payload = {};
  for (const [k, v] of Object.entries(next)) {
    if (k === 'custom_fields') {
      const changed = customDiff(
        v as Record<string, unknown>,
        prev ? ((prev.custom_fields ?? {}) as Record<string, unknown>) : null,
      );
      if (Object.keys(changed).length > 0) out[k] = changed;
    } else if (k === 'group_ids' || k === 'tags') {
      // Массив: агуулгаар харьцуулна; шинэ машинд хоосон бол илгээхгүй.
      const next = (v as string[]).join(',');
      if (prev ? ((prev[k] as string[] | undefined) ?? []).join(',') !== next : next !== '') out[k] = v;
    } else if (prev ? prev[k] !== v : v !== null) {
      out[k] = v;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

export class UnitSaveError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'UnitSaveError';
  }
}

/** API (problem+json `{detail}`, Nest `{message}`) эсвэл BFF (`{error:{message}}`)-ийн алдааны текст. */
function messageOf(body: unknown): string | null {
  const r = z
    .union([
      z.object({ error: z.object({ message: z.string() }) }).transform((x) => x.error.message),
      z.object({ detail: z.string() }).transform((x) => x.detail),
      z
        .object({ message: z.union([z.string(), z.array(z.string())]) })
        .transform((x) => (Array.isArray(x.message) ? x.message.join(', ') : x.message)),
    ])
    .safeParse(body);
  return r.success ? r.data.slice(0, 300) : null;
}

export async function call(path: string, init: RequestInit, fetchFn: typeof fetch): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchFn(`/api/v1/${path}`, {
      ...init,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      cache: 'no-store',
    });
  } catch {
    throw new UnitSaveError(tr('Сүлжээ эсвэл хугацаа хэтэрсэн. Дахин оролдоно уу'), 0);
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const fallback = res.status === 403 ? tr('Машин засах эрх танд алга') : httpText(res.status);
    throw new UnitSaveError(messageOf(body) ?? fallback, res.status);
  }
  return body;
}

export async function loadUnit(id: string, fetchFn: typeof fetch = fetch): Promise<ApiUnit> {
  const r = ApiUnit.safeParse(await call(`units/${encodeURIComponent(id)}`, {}, fetchFn));
  if (!r.success) throw new UnitSaveError(tr('Машины мэдээлэл: хариуны хэлбэр буруу'), 0);
  return r.data;
}

export async function saveUnit(id: string | null, body: Payload, fetchFn: typeof fetch = fetch): Promise<ApiUnit> {
  const init: RequestInit = {
    method: id ? 'PATCH' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  };
  const r = ApiUnit.safeParse(await call(id ? `units/${encodeURIComponent(id)}` : 'units', init, fetchFn));
  if (!r.success) throw new UnitSaveError(tr('Хадгалсан ч хариуны хэлбэр буруу'), 0);
  return r.data;
}

/** `/v1/me`-ийн эрхээс: машин бүртгэх/засах боломжтой эсэх. Алдаа бол false (товч л нуугдана). */
export async function canConfigureUnits(fetchFn: typeof fetch = fetch): Promise<boolean> {
  try {
    const body = await call('me', {}, fetchFn);
    const r = z.object({ permissions: z.array(z.string()) }).safeParse(body);
    return r.success && r.data.permissions.includes('units.configure');
  } catch {
    return false;
  }
}
