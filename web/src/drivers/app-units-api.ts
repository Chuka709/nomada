// Жолооч аппаасаа сонгож болох машин (`/v1/drivers/{id}/app-units`). Харах — `drivers.view`, өөрчлөх — `drivers.manage`.
import { t } from '@/i18n/t';
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';

export const MAX_APP_UNITS = 200;
const AppUnits = z.object({
  data: z.array(z.object({ id: z.string(), name: z.string(), plate_number: z.string().nullable() })),
  hidden: z.number(),
});
export type AppUnits = z.infer<typeof AppUnits>;
const at = (id: string): string => `drivers/${encodeURIComponent(id)}/app-units`;

export const getAppUnits = async (id: string, fetchFn: typeof fetch = fetch): Promise<AppUnits> =>
  parse(AppUnits, await call(at(id), {}, fetchFn));
export const setAppUnits = async (id: string, units: string[], fetchFn: typeof fetch = fetch): Promise<AppUnits> =>
  parse(AppUnits, await call(at(id), json('PUT', { unit_ids: units }), fetchFn));

const NAMES = 3;
export function choiceText(c: AppUnits): { title: string; detail: string } {
  const n = c.data.length + c.hidden;
  if (n === 0) return { title: t('Машинаа сонгох эрхгүй'), detail: t('Зөвхөн диспетчер машин онооно.') };
  const names = c.data.slice(0, NAMES).map((u) => u.name);
  const more = n - names.length;
  return {
    title: t('{0} машинаас сонгоно', n),
    detail:
      names.length === 0 ? t('Өөр бүлгийн машин') : `${names.join(', ')}${more > 0 ? t(', бусад {0}', more) : ''}`,
  };
}
