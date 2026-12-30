// Суурилуулалтын ажлын хэлбэр, төлөвийн бичвэр. Админ вэб (`admin-web/`) мөн ашиглана: энд API дуудахгүй.
import { t } from '@/i18n/t';
import { z } from 'zod';
import { addDays, dateTime, tenantZone } from '@/ui/zone';

export const MAX_JOB_UNITS = 100;
export const MAX_DAYS = 30;

export const Job = z.object({
  id: z.string(),
  status: z.enum(['invited', 'link_needed', 'accepted', 'expired', 'done', 'cancelled']),
  installer_name: z.string(),
  installer_phone: z.string(),
  note: z.string().nullable(),
  new_unit_limit: z.number(),
  units: z.array(z.object({ id: z.string(), name: z.string(), plate_number: z.string().nullable() })),
  expires_on: z.string(),
  accepted_at: z.string().nullable(),
  detached: z.boolean(),
  invite_expires_at: z.string().nullable(),
  closed_at: z.string().nullable(),
  created_at: z.string(),
  created_by: z.string().nullable(),
  /** Байгууллагын хүсэлтээр Nomada-гийн дэмжлэг үүсгэсэн. */
  by_support: z.boolean(),
  result_note: z.string().nullable(),
  finished_units: z.number(),
});
export type Job = z.infer<typeof Job>;
/** Token нь `#`-ийн ард: хөтөч серверт илгээдэггүй тул лог, referrer-д үлдэхгүй. */
export const installUrl = (origin: string, token: string): string => `${origin}/m/install/start#${token}`;

/** Өнөөдрөөс `offset` хоногийн дараах өдөр, байгууллагын цагаар (серверийн шалгалттай ижил). */
export const dayFrom = (now: Date, offset: number, tz = tenantZone()): string =>
  addDays(dateTime(now.getTime(), tz).slice(0, 10), offset);

/** `when` — цагийг бичвэр болгоно. `bad` — хүн юм хийх шаардлагатай. */
export function jobStatus(j: Job, when: (iso: string) => string): { title: string; detail: string; bad: boolean } {
  const until = t('{0}-ыг дуустал', j.expires_on);
  const closed = j.closed_at ? when(j.closed_at) : '';
  switch (j.status) {
    case 'invited':
      return {
        title: t('Хүлээж аваагүй'),
        detail: j.invite_expires_at ? t('Холбоос {0} хүртэл', when(j.invite_expires_at)) : until,
        bad: false,
      };
    case 'link_needed':
      return {
        title: t('Шинэ холбоос хэрэгтэй'),
        detail: j.detached ? t('Суурилуулагчийн PIN шинэчлэгдсэн') : t('Өмнөх холбоосын хугацаа дууссан'),
        bad: true,
      };
    case 'accepted':
      return {
        title:
          j.finished_units > 0
            ? t('{0}/{1} дууссан', String(j.finished_units), String(j.units.length))
            : t('Хүлээж авсан'),
        detail: until,
        bad: false,
      };
    case 'expired':
      return { title: t('Хугацаа дууссан'), detail: t('{0}. Сунгавал үргэлжилнэ', j.expires_on), bad: true };
    case 'done':
      return { title: t('Дууссан#ажил'), detail: closed, bad: false };
    case 'cancelled':
      return { title: t('Цуцалсан#төлөв'), detail: closed, bad: false };
  }
}
/** «2885 УБА, 6929 УАК ба өөр 3»; шинэ машины хязгаар. */
export function jobUnits(j: Pick<Job, 'units' | 'new_unit_limit'>): { names: string; extra: string | null } {
  const shown = j.units.slice(0, 3).map((u) => u.name);
  const rest = j.units.length - shown.length;
  const extra = j.new_unit_limit > 0 ? t('Шинэ машин {0} хүртэл', String(j.new_unit_limit)) : null;
  if (shown.length === 0) return { names: extra ?? t('Машин үлдээгүй'), extra: null };
  return { names: shown.join(', ') + (rest > 0 ? t(' ба өөр {0}', String(rest)) : ''), extra };
}
/** Суурилуулагч ажилд гар хүрч болох үе эхэлсэн: үзэх дүнтэй. */
export const hasResult = (j: Pick<Job, 'accepted_at'>): boolean => j.accepted_at !== null;
