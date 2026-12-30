// Байгууллагын бүх өгөгдлийг татах (M09, `/v1/data-exports`).
import { t } from '@/i18n/t';
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';
import { dateTime } from '@/ui/zone';

const DataExport = z.object({
  id: z.string(),
  status: z.enum(['queued', 'running', 'ready', 'failed', 'expired']),
  by_support: z.boolean(),
  units_done: z.number(),
  units_total: z.number(),
  bytes: z.number().nullable(),
  created_at: z.string(),
  finished_at: z.string().nullable(),
  expires_at: z.string().nullable(),
});
export type DataExport = z.infer<typeof DataExport>;

const Exports = z.object({ data: z.array(DataExport), delete_after: z.string().nullable().default(null) });
export type Exports = z.infer<typeof Exports>;
export const listExports = async (fetchFn: typeof fetch = fetch): Promise<Exports> =>
  parse(Exports, await call('data-exports', {}, fetchFn));
export async function requestExport(fetchFn: typeof fetch = fetch): Promise<void> {
  await call('data-exports', json('POST', {}), fetchFn);
}
export const fileUrl = (id: string): string => `/api/v1/data-exports/${encodeURIComponent(id)}/file`;

export const working = (e: DataExport): boolean => e.status === 'queued' || e.status === 'running';
export const sizeText = (n: number): string =>
  n < 1024 ** 2
    ? t('1 МБ-аас бага')
    : n < 1024 ** 3
      ? t('{0} МБ', String(Math.round(n / 1024 ** 2)))
      : t('{0} ГБ', (n / 1024 ** 3).toFixed(1));
export const whenIso = (iso: string, tz: string): string => dateTime(Date.parse(iso), tz).slice(0, 16);

/** Холбоосын `#` дараах token. Бусад бүх утга хүчингүй. */
export const tokenOf = (hash: string): string | null => /^#(exp_[\w-]{64})$/.exec(hash)?.[1] ?? null;
const LinkInfo = z.object({ organization: z.string(), bytes: z.number(), expires_at: z.string() });
export type LinkInfo = z.infer<typeof LinkInfo>;
/** `null` — холбоос хүчингүй болсон. Сүлжээний алдаа шиднэ. */
export async function checkLink(token: string, fetchFn: typeof fetch = fetch): Promise<LinkInfo | null> {
  const res = await fetchFn('/export/check', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
    cache: 'no-store',
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 410) return null;
  if (!res.ok) throw new Error(`check ${String(res.status)}`);
  return LinkInfo.parse(await res.json());
}
