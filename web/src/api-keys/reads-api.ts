// API түлхүүрээр юу уншсан (ADR-0047): `/v1/api-key-reads`.
import { t } from '@/i18n/t';
import { z } from 'zod';
import { call, parse } from '@/geofences/geofence-api';

export const KIND_LABEL: Record<string, string> = {
  units: t('Машины жагсаалт'),
  groups: t('Машины бүлэг'),
  states: t('Байршил, төлөв'),
  tracks: t('Явсан зам'),
  trips: t('Аялал'),
  alerts: t('Анхааруулга'),
  drivers: t('Жолооч'),
  geofences: t('Геозон'),
  orders: t('Захиалга'),
  order_files: t('Захиалгын зураг'),
};
const Read = z.object({
  id: z.string(),
  api_key: z.object({ id: z.string(), name: z.string(), revoked: z.boolean() }),
  day: z.string(),
  kind: z.string(),
  data_from: z.string().nullable(),
  data_to: z.string().nullable(),
  first_at: z.string(),
  last_at: z.string(),
  requests: z.number(),
  records: z.number(),
  unit_count: z.number(),
  ips: z.array(z.string()),
});
export type KeyRead = z.infer<typeof Read>;
const Page = z.object({ data: z.array(Read), next_cursor: z.string().nullable() });
const Unit = z.object({ id: z.string(), name: z.string(), plate_number: z.string().nullable() });
export type ReadUnit = z.infer<typeof Unit>;
const Units = z.object({ data: z.array(Unit), next_cursor: z.string().nullable() });

export interface ReadFilter {
  key: string;
  kind: string;
  unit: string;
}
export async function listReads(
  f: ReadFilter,
  after: string | null = null,
  fetchFn: typeof fetch = fetch,
): Promise<z.infer<typeof Page>> {
  const p = new URLSearchParams({ limit: '50' });
  if (f.key) p.set('api_key_id', f.key);
  if (f.kind) p.set('kind', f.kind);
  if (f.unit) p.set('unit_id', f.unit);
  if (after) p.set('after', after);
  return parse(Page, await call(`api-key-reads?${p.toString()}`, {}, fetchFn));
}
export async function listReadUnits(
  id: string,
  after: string | null = null,
  fetchFn: typeof fetch = fetch,
): Promise<z.infer<typeof Units>> {
  const p = new URLSearchParams({ limit: '200' });
  if (after) p.set('after', after);
  return parse(Units, await call(`api-key-reads/${encodeURIComponent(id)}/units?${p.toString()}`, {}, fetchFn));
}

/** Асуусан хугацаа; хугацаагүй өгөгдөлд хоосон. */
export function period(r: Pick<KeyRead, 'data_from' | 'data_to'>): string {
  if (r.data_from && r.data_to) return r.data_from === r.data_to ? r.data_from : `${r.data_from} – ${r.data_to}`;
  if (r.data_from) return t('{0}-өөс хойш', r.data_from);
  return r.data_to ? t('{0} хүртэл', r.data_to) : '';
}
export function byDay(reads: readonly KeyRead[]): { day: string; reads: KeyRead[] }[] {
  const out: { day: string; reads: KeyRead[] }[] = [];
  for (const r of reads) {
    const last = out.at(-1);
    if (last?.day === r.day) last.reads.push(r);
    else out.push({ day: r.day, reads: [r] });
  }
  return out;
}
