// Гадны системийн API түлхүүр (docs/16, ADR-0021 §8): `/v1/api-keys`.
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';

export const SCOPES = ['orders:read', 'orders:write'] as const;
export type Scope = (typeof SCOPES)[number];
export const SCOPE_LABEL: Record<Scope, string> = {
  'orders:read': 'Захиалга унших',
  'orders:write': 'Захиалга нэмэх, засах, цуцлах',
};
export const MAX_IPS = 20;
export const MAX_GROUPS = 50;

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

export type Expiry = 'keep' | 'never' | '90' | '365';
export const EXPIRY_LABEL: Record<Exclude<Expiry, 'keep'>, string> = {
  '90': '90 хоног',
  '365': '1 жил',
  never: 'Хугацаагүй',
};
export function expiresAt(e: Expiry, now: Date): string | null | undefined {
  if (e === 'keep') return undefined;
  return e === 'never' ? null : new Date(now.getTime() + Number(e) * 86_400_000).toISOString();
}
/** Мөр, таслал, зайгаар салгасан хаягууд. */
export const parseIps = (text: string): string[] => [...new Set(text.split(/[\s,;]+/).filter(Boolean))];
