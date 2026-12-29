// Дүрмийг өнгөрсөн хугацаанд дахин тооцох (M02, `/v1/alert-rules/{id}/recompute`): захиалах, явц, зогсоох, үр дүнгийн үг.
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';
import type { AlertRule } from './rules-api';

export const RECOMPUTE_DAYS = [1, 7, 14, 31] as const;

const count = z.number().int().min(0);
export const Recompute = z.object({
  id: z.string(),
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  status: z.enum(['queued', 'running', 'done', 'failed', 'cancelled']),
  units_total: count,
  units_done: count,
  added: count,
  removed: count,
  changed: count,
  kept: count,
  error: z.string().nullable(),
});
export type Recompute = z.infer<typeof Recompute>;

const path = (rule: string): string => `alert-rules/${encodeURIComponent(rule)}/recompute`;
export async function startRecompute(
  rule: Pick<AlertRule, 'id' | 'version'>,
  days: number,
  fetchFn: typeof fetch = fetch,
): Promise<Recompute> {
  return parse(Recompute, await call(path(rule.id), json('POST', { version: rule.version, days }), fetchFn));
}
export async function lastRecompute(rule: string, fetchFn: typeof fetch = fetch): Promise<Recompute | null> {
  return parse(z.object({ data: Recompute.nullable() }), await call(path(rule), {}, fetchFn)).data;
}
export async function cancelRecompute(rule: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(path(rule), { method: 'DELETE' }, fetchFn);
}

export const isActive = (r: Recompute): boolean => r.status === 'queued' || r.status === 'running';

const ERRORS: Record<string, string> = {
  rule_changed: 'Тооцож байх хооронд дүрэм өөрчлөгдсөн эсвэл унтарсан. Дахин эхлүүлнэ үү.',
  too_many_alerts: '50 000-аас олон анхааруулга гарахаар байна. Дүрмээ чангатгах эсвэл хоногоо цөөлнө үү.',
  too_many_points: 'Нэг машины мэдээлэл хэт олон байна. Хоногоо цөөлнө үү.',
  too_many_zones: 'Дүрэмд 1000-аас олон геозон хамаарч байна. Цөөн бүлэг сонгоно уу.',
  timeout: 'Тооцоо хэт удсан тул зогслоо. Хоногоо цөөлнө үү.',
};
/** Дууссан тооцооны дүн: гарчиг, тайлбар. */
export function outcome(r: Recompute): { title: string; text: string; bad: boolean } {
  const parts = [
    r.added > 0 && `${String(r.added)} нэмэгдсэн`,
    r.removed > 0 && `${String(r.removed)} хасагдсан`,
    r.changed > 0 && `${String(r.changed)} анхааруулгын цаг өөрчлөгдсөн`,
    r.kept > 0 && `${String(r.kept)} хэвээр`,
  ].filter((x) => x !== false);
  const total = r.added + r.removed + r.changed;
  if (r.status === 'done') {
    return {
      title: total === 0 ? 'Дахин тооцлоо. Өөрчлөлт гарсангүй' : 'Дахин тооцлоо',
      text: parts.length > 0 ? `Анхааруулга: ${parts.join(', ')}.` : 'Энэ хугацаанд дүрэмд таарах анхааруулга алга.',
      bad: false,
    };
  }
  // Машин бүр тусдаа шинэчлэгддэг тул дунд нь зогссон бол зарим нь аль хэдийн шинэ.
  const partly =
    total > 0 ? ` Зарим машины анхааруулга шинэчлэгдсэн: ${parts.join(', ')}.` : ' Анхааруулга өөрчлөгдөөгүй.';
  return r.status === 'cancelled'
    ? { title: 'Зогсоосон', text: partly.trim(), bad: false }
    : {
        title: 'Дахин тооцож чадсангүй',
        text: (ERRORS[r.error ?? ''] ?? 'Системд түр саатал гарлаа. Дараа дахин оролдоно уу.') + partly,
        bad: true,
      };
}
