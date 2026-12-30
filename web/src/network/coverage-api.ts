// Сүлжээний хамрах хүрээ (`GET /v1/network/coverage`, ADR-0036): татах, нүдийг ангилах. React-гүй, тестлэгдэхүйц.
import { t } from '@/i18n/t';
import { z } from 'zod';
import { call, parse } from '@/geofences/geofence-api';
import { Generation, Operator } from './network-text';

const counts = {
  points: z.number(),
  no_network: z.number(),
  late: z.number(),
  signal_percent: z.number().nullable(),
};
const Cell = z.object({
  ...counts,
  id: z.string(),
  units: z.number(),
  ring: z.array(z.tuple([z.number(), z.number()])),
});
export type Cell = z.infer<typeof Cell>;
const Coverage = z.object({
  truncated: z.boolean(),
  summary: z.object({ ...counts, units: z.number(), reported: z.number() }),
  operators: z.array(z.object({ ...counts, operator: Operator, generation: Generation })),
  cells: z.array(Cell),
});
export type Coverage = z.infer<typeof Coverage>;

const DAY_MS = 86_400_000;
export const COVERAGE_DAYS = [1, 7, 31] as const;
export type CoverageDays = (typeof COVERAGE_DAYS)[number];

/** Томруулалт → H3 түвшин: улсаар 17 км, аймгаар 2.4 км, хотоор 0.9 км өргөн нүд. */
export const detailOf = (zoom: number): number => (zoom < 7 ? 5 : zoom < 10 ? 7 : 8);

export async function loadCoverage(
  q: { days: CoverageDays; unitId: string; detail: number; now: number },
  fetchFn: typeof fetch = fetch,
): Promise<Coverage> {
  const qs = new URLSearchParams({
    from: new Date(q.now - q.days * DAY_MS).toISOString(),
    to: new Date(q.now).toISOString(),
    detail: String(q.detail),
  });
  if (q.unitId) qs.set('unit_id', q.unitId);
  return parse(Coverage, await call(`network/coverage?${qs.toString()}`, {}, fetchFn));
}

/** Нүдний ангилал. Дохио нь дөрвөн шат; «сүлжээгүй» нь нэг ч цэг байсан бол давуу: анхаарах газар нь тэр. */
export type Level = 'none' | 's1' | 's2' | 's3' | 's4' | 'late' | 'unknown';
export function levelOf(c: Pick<Cell, 'points' | 'no_network' | 'late' | 'signal_percent'>): Level {
  if (c.no_network > 0) return 'none';
  if (c.signal_percent !== null) {
    return c.signal_percent <= 25 ? 's1' : c.signal_percent <= 50 ? 's2' : c.signal_percent <= 75 ? 's3' : 's4';
  }
  return c.late * 2 >= c.points ? 'late' : 'unknown';
}

/** Суурь зураг харанхуй горимд ч цайвар: өнгө нь горимоос хамаарахгүй. */
export const LEVELS: readonly { key: Level; color: string; label: string }[] = [
  { key: 's4', color: '#0b544c', label: t('Маш сайн, 76–100%') },
  { key: 's3', color: '#1d8678', label: t('Сайн, 51–75%') },
  { key: 's2', color: '#5db5a9', label: t('Сул, 26–50%') },
  { key: 's1', color: '#a9d8d1', label: t('Маш сул, 0–25%') },
  { key: 'none', color: '#c2281d', label: t('Сүлжээгүй цэгтэй') },
  { key: 'late', color: '#e08a1e', label: t('Нөхөж ирсэн, шалтгаан нь тодорхойгүй') },
  { key: 'unknown', color: '#8b948e', label: t('Дохио мэдээлдэггүй төхөөрөмж') },
];
export const colorOf = (level: Level): string => LEVELS.find((l) => l.key === level)?.color ?? '#8b948e';

/** «12.3%»; 0-ээс ялгаатай ч дугуйрч 0 болохоор бол «<0.1%». */
export function share(part: number, whole: number): string {
  if (whole === 0 || part === 0) return '0%';
  const p = (part / whole) * 100;
  return p < 0.1 ? '<0.1%' : `${String(Number(p.toFixed(1)))}%`;
}

export function boundsOf(cells: readonly Cell[]): [[number, number], [number, number]] | null {
  let box: [[number, number], [number, number]] | null = null;
  for (const [lon, lat] of cells.flatMap((c) => c.ring)) {
    box = box
      ? [
          [Math.min(box[0][0], lon), Math.min(box[0][1], lat)],
          [Math.max(box[1][0], lon), Math.max(box[1][1], lat)],
        ]
      : [
          [lon, lat],
          [lon, lat],
        ];
  }
  return box;
}
