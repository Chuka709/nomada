// Хоёр шатлалт нэвтрэлт (M09, ADR-0038, 0048): өөрийн төлөв, байгууллагын бодлого.
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';

const MyMfa = z.object({
  enabled: z.boolean().nullable(),
  required: z.boolean(),
  // Хуучин API-д байхгүй.
  recommended: z.boolean().default(false),
});
export type MyMfa = z.infer<typeof MyMfa>;
const Policy = z.object({ everyone: z.boolean(), remaining: z.number() });
export type MfaPolicy = z.infer<typeof Policy>;

/** Нэвтрэх серверийн хуудсаар апп холбоод энд буцаж ирнэ. */
export const MFA_SETUP_URL = '/auth/login?setup=mfa&to=/settings/sessions';

export async function getMyMfa(fetchFn: typeof fetch = fetch): Promise<MyMfa> {
  return parse(MyMfa, await call('me/mfa', {}, fetchFn));
}
export async function getMfaPolicy(fetchFn: typeof fetch = fetch): Promise<MfaPolicy> {
  return parse(Policy, await call('mfa-policy', {}, fetchFn));
}
export async function setMfaPolicy(everyone: boolean, fetchFn: typeof fetch = fetch): Promise<MfaPolicy> {
  return parse(Policy, await call('mfa-policy', json('PUT', { everyone }), fetchFn));
}
/** Хүн бүрд шаардлага тавьж дуустал хэсэг хэсгээр. Ахиц гарахгүй бол зогсоно: үлдсэнийг дараа үргэлжлүүлнэ. */
export async function applyMfaPolicy(
  onProgress: (p: MfaPolicy) => void,
  fetchFn: typeof fetch = fetch,
): Promise<MfaPolicy> {
  let last = Infinity;
  for (;;) {
    const p = parse(Policy, await call('mfa-policy/apply', json('POST', {}), fetchFn));
    onProgress(p);
    if (p.remaining === 0 || p.remaining >= last) return p;
    last = p.remaining;
  }
}
