// Гадны системийн API түлхүүр (docs/16, ADR-0021 §8): `/v1/api-keys`.
import { t } from '@/i18n/t';
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';

export const SCOPES = [
  'units:read',
  'states:read',
  'tracks:read',
  'trips:read',
  'events:read',
  'drivers:read',
  'geofences:read',
  'geofences:write',
  'orders:read',
  'orders:write',
] as const;
export type Scope = (typeof SCOPES)[number];
export const SCOPE_LABEL: Record<Scope, string> = {
  'units:read': t('Машин, бүлгийн жагсаалт унших'),
  'states:read': t('Сүүлийн байршил, төлөв унших'),
  'tracks:read': t('Явсан зам унших'),
  'trips:read': t('Аялал, зогсолт унших'),
  'events:read': t('Анхааруулга унших'),
  'drivers:read': t('Жолооч унших: нэр, утас, үнэмлэх'),
  'geofences:read': t('Геозон унших'),
  'geofences:write': t('Геозон нэмэх, засах, устгах'),
  'orders:read': t('Захиалга унших'),
  'orders:write': t('Захиалга нэмэх, засах, цуцлах'),
};
/** Маягтын хэсэг: эхнийх нь зөвхөн унших. */
export const SCOPE_GROUPS: readonly { title: string; scopes: readonly Scope[] }[] = [
  {
    title: t('Машин, жолоочийн өгөгдөл'),
    scopes: ['units:read', 'states:read', 'tracks:read', 'trips:read', 'events:read', 'drivers:read'],
  },
  { title: t('Геозон'), scopes: ['geofences:read', 'geofences:write'] },
  { title: t('Захиалга'), scopes: ['orders:read', 'orders:write'] },
];
const SHORT: Record<Scope, string> = {
  'units:read': t('машин'),
  'states:read': t('байршил'),
  'tracks:read': t('зам#явсан'),
  'trips:read': t('аялал'),
  'events:read': t('анхааруулга'),
  'drivers:read': t('жолооч'),
  'geofences:read': t('геозон#олон'),
  'geofences:write': t('геозон нэмэх, засах, устгах'),
  'orders:read': t('захиалга'),
  'orders:write': t('захиалга нэмэх, засах, цуцлах'),
};
const isScope = (s: string): s is Scope => (SCOPES as readonly string[]).includes(s);
/** Жагсаалтад: «Унших: машин, байршил», «Бичих: захиалга …». Танихгүй scope-ийг нэрээр нь. */
export function scopeLines(scopes: readonly string[]): string[] {
  const text = (list: readonly string[]) => list.map((s) => (isScope(s) ? SHORT[s] : s)).join(', ');
  const write = scopes.filter((s) => s.endsWith(':write'));
  const read = scopes.filter((s) => !write.includes(s));
  return [
    ...(read.length > 0 ? [t('Унших: {0}', text(read))] : []),
    ...(write.length > 0 ? [t('Бичих: {0}', text(write))] : []),
  ];
}
export const MAX_IPS = 20;
export const MAX_GROUPS = 50;

const Totals = { requests: z.number(), errors: z.number() };
const ApiKey = z.object({
  id: z.string(),
  name: z.string(),
  hint: z.string(),
  scopes: z.array(z.string()),
  groups: z.array(z.object({ id: z.string(), name: z.string() })).nullable(),
  allowed_ips: z.array(z.string()),
  expires_at: z.string().nullable(),
  status: z.enum(['active', 'expired', 'idle']),
  last_used_at: z.string().nullable(),
  last_used_ip: z.string().nullable(),
  previous_expires_at: z.string().nullable(),
  created_at: z.string(),
  created_by: z.string().nullable(),
  usage_30d: z.object(Totals),
});
export type ApiKey = z.infer<typeof ApiKey>;
const Made = z.object({ api_key: ApiKey, key: z.string() });
export type Made = z.infer<typeof Made>;
export interface ApiKeyInput {
  name: string;
  scopes: Scope[];
  group_ids: string[] | null;
  allowed_ips: string[];
  /** Өгөөгүй бол хэвээр. */
  expires_at?: string | null;
}

const path = (id: string, rest = ''): string => `api-keys/${encodeURIComponent(id)}${rest}`;
export async function listApiKeys(fetchFn: typeof fetch = fetch): Promise<ApiKey[]> {
  return parse(z.object({ data: z.array(ApiKey) }), await call('api-keys', {}, fetchFn)).data;
}
export async function createApiKey(input: ApiKeyInput, fetchFn: typeof fetch = fetch): Promise<Made> {
  return parse(Made, await call('api-keys', json('POST', input), fetchFn));
}
export async function updateApiKey(id: string, input: ApiKeyInput, fetchFn: typeof fetch = fetch): Promise<ApiKey> {
  return parse(ApiKey, await call(path(id), json('PATCH', input), fetchFn));
}
export async function rotateApiKey(id: string, keepPrevious: boolean, fetchFn: typeof fetch = fetch): Promise<Made> {
  return parse(Made, await call(path(id, '/rotate'), json('POST', { keep_previous: keepPrevious }), fetchFn));
}
export async function revokeApiKey(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(path(id), { method: 'DELETE' }, fetchFn);
}
const Usage = z.object({
  days: z.array(z.object({ date: z.string(), ...Totals })),
  statuses: z.array(z.object({ status: z.number(), requests: z.number() })),
});
export type Usage = z.infer<typeof Usage>;
export async function apiKeyUsage(id: string, days: number, fetchFn: typeof fetch = fetch): Promise<Usage> {
  return parse(Usage, await call(path(id, `/usage?days=${String(days)}`), {}, fetchFn));
}

export type Expiry = 'keep' | 'never' | '90' | '365';
export const EXPIRY_LABEL: Record<Exclude<Expiry, 'keep'>, string> = {
  '90': t('90 хоног'),
  '365': t('1 жил'),
  never: t('Хугацаагүй'),
};
export function expiresAt(e: Expiry, now: Date): string | null | undefined {
  if (e === 'keep') return undefined;
  return e === 'never' ? null : new Date(now.getTime() + Number(e) * 86_400_000).toISOString();
}
/** Мөр, таслал, зайгаар салгасан хаягууд. */
export const parseIps = (text: string): string[] => [...new Set(text.split(/[\s,;]+/).filter(Boolean))];
