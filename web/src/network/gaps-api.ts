// «Энд сүлжээ тасардаг уу» (`GET /v1/network/gaps`, ADR-0051): холбоогүй машины сүүлийн байршлын орчны түүх. React-гүй.
import { t } from '@/i18n/t';
import { z } from 'zod';
import { call, parse } from '@/geofences/geofence-api';
import { formatHours } from '@/units/unit-panel';

const Gap = z.object({
  unit_id: z.string(),
  silent_since: z.string(),
  kind: z.enum(['usual', 'unusual', 'unknown']),
  typical_s: z.number().nullable(),
  overdue: z.boolean(),
});
export type Gap = z.infer<typeof Gap>;

/** Серверийн нэг хүсэлтийн дээд тоо. */
export const MAX_GAP_UNITS = 10;

export async function loadGaps(unitIds: readonly string[], fetchFn: typeof fetch = fetch): Promise<Gap[]> {
  const qs = new URLSearchParams({ unit_ids: unitIds.slice(0, MAX_GAP_UNITS).join(',') });
  return parse(z.object({ data: z.array(Gap) }), await call(`network/gaps?${qs.toString()}`, {}, fetchFn)).data;
}

/** Ердийн тасралт, хугацаа нь ч хэтрээгүй: яаралтай биш. */
export const isExpected = (g: Gap): boolean => g.kind === 'usual' && !g.overdue;

/** Мэдээлэл дутуу бол null: таахгүй. */
export function gapText(g: Gap): string | null {
  if (g.kind === 'unusual') return t('Энэ орчимд сүлжээ тасрах нь ховор. Төхөөрөмж, тэжээлийг шалгана уу');
  if (g.kind !== 'usual' || g.typical_s === null) return null;
  const usual = formatHours(Math.max(60, g.typical_s) * 1000);
  return g.overdue
    ? t('Энэ орчимд сүлжээ ихэвчлэн {0} тасардаг, одоо түүнээс хамаагүй удлаа', usual)
    : t('Энэ орчимд сүлжээ ихэвчлэн {0} тасардаг', usual);
}
