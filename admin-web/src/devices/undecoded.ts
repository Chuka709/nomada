// Decoder задалж чадаагүй пакетын тоо (`/admin/v1/undecoded/summary`, M08, ADR-0044).
import { z } from 'zod';
import { call } from '@/lib/api';

const Row = z.object({
  reason: z.string(),
  protocol: z.string(),
  decoder_version: z.string(),
  packets: z.number(),
  resolved: z.number(),
  devices: z.number(),
  last_seen: z.string(),
});
export type UndecodedRow = z.infer<typeof Row>;
const Summary = z.object({ items: z.array(Row), truncated: z.boolean() });

export const undecodedSummary = (days: number): Promise<z.infer<typeof Summary>> =>
  call(Summary, `undecoded/summary?since_days=${String(days)}`);

/** `mend`: decoder зассаны дараа `gateway reprocess`-ээр нөхөж болно (gateway Selection.REASONS). */
const REASONS: Record<string, { label: string; mend: boolean }> = {
  parse_error: { label: 'Агуулгыг нь уншиж чадаагүй', mend: true },
  invalid_value: { label: 'Боломжгүй утгатай', mend: true },
  unsupported_format: { label: 'Дэмжээгүй хувилбар', mend: true },
  crc_mismatch: { label: 'Дамжихдаа эвдэрсэн', mend: false },
  unknown_device: { label: 'Бүртгэлгүй төхөөрөмж', mend: false },
  inactive_device: { label: 'Идэвхгүй төхөөрөмж', mend: false },
};

export const reasonLabel = (reason: string): string => REASONS[reason]?.label ?? reason;
export const canMend = (reason: string): boolean => REASONS[reason]?.mend ?? false;

/** Засвар хүлээж байгаа нь эхэнд, дараа нь үлдсэн тоогоор. */
export function sortUndecoded(rows: UndecodedRow[]): UndecodedRow[] {
  const left = (r: UndecodedRow): number => (canMend(r.reason) ? r.packets - r.resolved : -1);
  return rows.toSorted((a, b) => left(b) - left(a) || b.packets - a.packets);
}
