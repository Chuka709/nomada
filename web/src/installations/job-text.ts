// Суурилуулалтын ажлын хэлбэр, төлөвийн бичвэр. Админ вэб (`admin-web/`) мөн ашиглана: энд API дуудахгүй.
import { z } from 'zod';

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

const two = (n: number): string => String(n).padStart(2, '0');
/** Өнөөдрөөс `offset` хоногийн дараах өдөр, хөтчийн цагаар. Эцсийн шалгалт серверт, байгууллагын цагаар. */
export function dayFrom(now: Date, offset: number): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  return `${String(d.getFullYear())}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** `when` — цагийг бичвэр болгоно. `bad` — хүн юм хийх шаардлагатай. */
export function jobStatus(j: Job, when: (iso: string) => string): { title: string; detail: string; bad: boolean } {
  const until = `${j.expires_on}-ыг дуустал`;
  const closed = j.closed_at ? when(j.closed_at) : '';
  switch (j.status) {
    case 'invited':
      return {
        title: 'Хүлээж аваагүй',
        detail: j.invite_expires_at ? `Холбоос ${when(j.invite_expires_at)} хүртэл` : until,
        bad: false,
      };
    case 'link_needed':
      return {
        title: 'Шинэ холбоос хэрэгтэй',
        detail: j.detached ? 'Суурилуулагчийн PIN шинэчлэгдсэн' : 'Өмнөх холбоосын хугацаа дууссан',
        bad: true,
      };
    case 'accepted':
      return {
        title: j.finished_units > 0 ? `${String(j.finished_units)}/${String(j.units.length)} дууссан` : 'Хүлээж авсан',
        detail: until,
        bad: false,
      };
    case 'expired':
      return { title: 'Хугацаа дууссан', detail: `${j.expires_on}. Сунгавал үргэлжилнэ`, bad: true };
    case 'done':
      return { title: 'Дууссан', detail: closed, bad: false };
    case 'cancelled':
      return { title: 'Цуцалсан', detail: closed, bad: false };
  }
}
/** «2885 УБА, 6929 УАК ба өөр 3»; шинэ машины хязгаар. */
export function jobUnits(j: Pick<Job, 'units' | 'new_unit_limit'>): { names: string; extra: string | null } {
  const shown = j.units.slice(0, 3).map((u) => u.name);
  const rest = j.units.length - shown.length;
  const extra = j.new_unit_limit > 0 ? `Шинэ машин ${String(j.new_unit_limit)} хүртэл` : null;
  if (shown.length === 0) return { names: extra ?? 'Машин үлдээгүй', extra: null };
  return { names: shown.join(', ') + (rest > 0 ? ` ба өөр ${String(rest)}` : ''), extra };
}
/** Суурилуулагч ажилд гар хүрч болох үе эхэлсэн: үзэх дүнтэй. */
export const hasResult = (j: Pick<Job, 'accepted_at'>): boolean => j.accepted_at !== null;
