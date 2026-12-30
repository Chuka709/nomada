import { createHash, randomBytes } from 'node:crypto';
import { SetMetadata } from '@nestjs/common';
import type { Permission } from '../access/builtin-roles';

// API түлхүүр (docs/16, ADR-0021 §8): `nmd_` + base64url(байгууллагын id 16 байт + санамсаргүй 32 байт). Байгууллагын id
// нууц биш: түлхүүрийг RLS-ийн дотор, тухайн байгууллагын мөрүүдээс хайхад л хэрэгтэй. Санд зөвхөн SHA-256.

export const API_KEY_SCOPES = [
  'units:read', 'states:read', 'tracks:read', 'trips:read', 'events:read', 'drivers:read',
  'geofences:read', 'geofences:write', 'orders:read', 'orders:write',
] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

/** Scope-ийг өгөх хүнд байх ёстой, мөн тэр scope-той хүсэлт авах эрх: түлхүүр үүсгэгчээсээ илүү эрхтэй болохгүй. */
export const SCOPE_PERMISSION: Record<ApiKeyScope, Permission> = {
  'units:read': 'positions.view',
  'states:read': 'positions.view',
  'tracks:read': 'positions.view',
  'trips:read': 'positions.view',
  'events:read': 'positions.view',
  'drivers:read': 'drivers.view',
  'geofences:read': 'positions.view',
  'geofences:write': 'geofences.edit',
  'orders:read': 'orders.manage',
  'orders:write': 'orders.manage',
};
const HEAVY_SCOPES: readonly ApiKeyScope[] = ['tracks:read', 'trips:read'];
/** Хүнд хүсэлт (ClickHouse-ийн түүх, олон цэгийн хаяг `address=true`): тусдаа, бага хурдны хязгаартай (`RateLimiter`). */
export const isHeavy = (scope: ApiKeyScope | undefined, query: unknown): boolean =>
  scope !== undefined && (HEAVY_SCOPES.includes(scope) || (query as { address?: unknown } | undefined)?.address === 'true');

const FORMAT = /^nmd_[A-Za-z0-9_-]{64}$/;

export const hashApiKey = (key: string): Buffer => createHash('sha256').update(key).digest();

export function newApiKey(tenantId: string): { key: string; hash: Buffer; hint: string } {
  const key = `nmd_${Buffer.concat([Buffer.from(tenantId.replaceAll('-', ''), 'hex'), randomBytes(32)]).toString('base64url')}`;
  return { key, hash: hashApiKey(key), hint: key.slice(-4) };
}

/** Хэлбэр нь буруу бол `null`. */
export function parseApiKey(raw: string): { tenantId: string; hash: Buffer } | null {
  if (!FORMAT.test(raw)) return null;
  const hex = Buffer.from(raw.slice(4), 'base64url').toString('hex', 0, 16);
  return { tenantId: hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5'), hash: hashApiKey(raw) };
}

export const API_KEY_SCOPE = 'nomada:apiKeyScope';
/**
 * Endpoint-ийг энэ scope-той API түлхүүрт нээнэ. Тэмдэглээгүй бүх endpoint түлхүүрт хаалттай. Түлхүүрийн `Principal`-д
 * `userId` нь түлхүүрийн id: `app.visible_unit_ids`-д ажиллана, харин `users` руу заасан баганад бичиж болохгүй (`actorOf`).
 */
export const AllowApiKey = (scope: ApiKeyScope): MethodDecorator => SetMetadata(API_KEY_SCOPE, scope);
