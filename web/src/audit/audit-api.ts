// Үйлдлийн бүртгэл (M09): `/v1/audit-log`.
import { z } from 'zod';
import { call, parse } from '@/geofences/geofence-api';

const Named = z.object({ id: z.string(), name: z.string().nullable() });
const Change = z.object({
  field: z.string(),
  old: z.unknown().optional(),
  new: z.unknown().optional(),
  added: z.array(Named).optional(),
  removed: z.array(Named).optional(),
  added_count: z.number().optional(),
  removed_count: z.number().optional(),
});
export type AuditChange = z.infer<typeof Change>;
const Entry = z.object({
  id: z.string(),
  at: z.string(),
  actor: z.object({ kind: z.string(), id: z.string().nullable(), name: z.string().nullable() }),
  action: z.string(),
  object: z.object({ type: z.string(), id: z.string(), name: z.string().nullable() }),
  changes: z.array(Change),
});
export type AuditEntry = z.infer<typeof Entry>;
const Page = z.object({ data: z.array(Entry), next_cursor: z.string().nullable(), timezone: z.string() });
export type AuditPage = z.infer<typeof Page>;

export const DAYS = [7, 30, 90, 0] as const;
export interface AuditFilter {
  /** 0 — бүх хугацаа. */
  days: (typeof DAYS)[number];
  /** '' | хэрэглэгчийн id | `kind:support` гэх мэт. */
  actor: string;
  /** '' | объектын төрөл | `action:export` — татсан бүх файл. */
  type: string;
  q: string;
}
export const NO_FILTER: AuditFilter = { days: 30, actor: '', type: '', q: '' };

export function auditQuery(f: AuditFilter, after: string | null, now: number): string {
  const p = new URLSearchParams({ limit: '50' });
  if (f.days > 0) p.set('from', new Date(now - f.days * 86_400_000).toISOString());
  if (f.actor.startsWith('kind:')) p.set('actor_kind', f.actor.slice(5));
  else if (f.actor) p.set('actor_id', f.actor);
  if (f.type.startsWith('action:')) p.set('action', f.type.slice(7));
  else if (f.type) p.set('object_type', f.type);
  if (f.q.trim()) p.set('q', f.q.trim());
  if (after) p.set('after', after);
  return p.toString();
}
export async function listAudit(
  f: AuditFilter,
  after: string | null = null,
  fetchFn: typeof fetch = fetch,
): Promise<AuditPage> {
  return parse(Page, await call(`audit-log?${auditQuery(f, after, Date.now())}`, {}, fetchFn));
}
