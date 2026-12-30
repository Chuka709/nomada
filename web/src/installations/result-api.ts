// Суурилуулалтын дүн (ADR-0023 §4): машин бүрийн төхөөрөмж, дуусгах үеийн шалгалт, зураг, тайлбар, үйлдлийн бүртгэл.
import { t } from '@/i18n/t';
import { z } from 'zod';
import { call, parse } from '@/geofences/geofence-api';
import { Job } from './jobs-api';

const Checks = z.object({
  connection: z.object({ status: z.enum(['ok', 'waiting']), messages: z.number() }),
  gps: z.object({ status: z.enum(['ok', 'waiting', 'not_sent']), satellites: z.number().nullable() }),
  ignition: z.object({
    status: z.enum(['ok', 'waiting', 'not_sent', 'not_wired']),
    seen_on: z.boolean(),
    seen_off: z.boolean(),
  }),
  power: z.object({ status: z.enum(['ok', 'waiting', 'not_sent']), volts: z.number().nullable() }),
  complete: z.boolean(),
});
export type Checks = z.infer<typeof Checks>;
const UnitResult = z.object({
  id: z.string(),
  name: z.string(),
  plate_number: z.string().nullable(),
  added: z.boolean(),
  note: z.string().nullable(),
  checks: Checks.nullable(),
  finished_at: z.string().nullable(),
  device: z
    .object({
      identifier: z.string(),
      model: z.string(),
      sim_phone: z.string().nullable(),
      sim_iccid: z.string().nullable(),
      removed_at: z.string().nullable(),
      replaced: z.string().nullable(),
    })
    .nullable(),
  photos: z.array(z.object({ id: z.string(), kind: z.enum(['placement', 'wiring', 'plate']) })),
});
export type UnitResult = z.infer<typeof UnitResult>;
const Event = z.object({
  // Шинэ төрөл нэмэгдэхэд хуучин хуудас эвдрэхгүй.
  kind: z.string(),
  unit: z.string().nullable(),
  detail: z.record(z.string(), z.unknown()),
  at: z.string(),
});
export type JobEvent = z.infer<typeof Event>;
const Result = z.object({ job: Job, units: z.array(UnitResult), events: z.array(Event) });
export type JobResult = z.infer<typeof Result>;

const path = (id: string): string => `installation-jobs/${encodeURIComponent(id)}`;
export const loadResult = async (id: string, fetchFn: typeof fetch = fetch): Promise<JobResult> =>
  parse(Result, await call(`${path(id)}/result`, {}, fetchFn));
export const photoUrl = (job: string, photo: string): string =>
  `/api/v1/${path(job)}/photos/${encodeURIComponent(photo)}`;

export const PHOTO_LABELS = { placement: t('Байрлал'), wiring: t('Холболт'), plate: t('Улсын дугаар') } as const;

export type Tone = 'ok' | 'open' | 'none';
/** Шалгалтын дүн, дуусгах үеийнх. */
export function checkLines(c: Checks): { title: string; text: string; tone: Tone }[] {
  const tone = (s: string): Tone => (s === 'ok' ? 'ok' : s === 'waiting' ? 'open' : 'none');
  const gps = c.gps.satellites === null ? t('Тогтсон') : t('Тогтсон, {0} дагуул', String(c.gps.satellites));
  const ignition = {
    ok: t('Асаах, унтраах ирсэн'),
    not_wired: t('Утас холбоогүй'),
    not_sent: t('Илгээдэггүй'),
    waiting: c.ignition.seen_on
      ? t('Зөвхөн асаасан нь ирсэн')
      : c.ignition.seen_off
        ? t('Зөвхөн унтраасан нь ирсэн')
        : t('Ирээгүй'),
  }[c.ignition.status];
  return [
    {
      title: t('Холболт'),
      text: c.connection.status === 'ok' ? t('Өгөгдөл ирсэн') : t('Өгөгдөл ирээгүй'),
      tone: tone(c.connection.status),
    },
    {
      title: 'GPS',
      text: c.gps.status === 'ok' ? gps : t('Байршил ирээгүй'),
      tone: c.gps.status === 'ok' ? 'ok' : 'open',
    },
    { title: t('Асаалт'), text: ignition, tone: tone(c.ignition.status) },
    {
      title: t('Гадаад тэжээл'),
      text:
        c.power.volts !== null
          ? t('{0} В', c.power.volts.toFixed(1))
          : c.power.status === 'waiting'
            ? t('Ирээгүй')
            : t('Илгээдэггүй'),
      // Мэдээллийн чанартай: дутууд тооцохгүй.
      tone: c.power.status === 'ok' ? 'ok' : 'none',
    },
  ];
}
export function unitState(u: Pick<UnitResult, 'finished_at' | 'checks' | 'device'>): { text: string; warn: boolean } {
  if (u.finished_at)
    return u.checks?.complete
      ? { text: t('Дууссан#ажил'), warn: false }
      : { text: t('Дутуу шалгалттай дууссан'), warn: true };
  if (u.device && !u.device.removed_at) return { text: t('Холбосон, дуусгаагүй'), warn: true };
  return { text: t('Хийгээгүй'), warn: false };
}
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
export function eventText(e: Pick<JobEvent, 'kind' | 'detail'>): string {
  const id = str(e.detail['identifier']);
  switch (e.kind) {
    case 'unit_added':
      return t('Шинэ машин бүртгэсэн');
    case 'device_installed':
      return t('{0} холбосон{1}', id, e.detail['replaced'] ? t(', {0}-ийг салгасан', str(e.detail['replaced'])) : '');
    case 'device_removed':
      return t('{0} салгасан', id);
    case 'ignition_none':
      return t('Асаалтын утасгүй гэж тэмдэглэсэн');
    case 'ignition_connected':
      return t('Асаалтын утас холбосон гэж тэмдэглэсэн');
    case 'photo_removed':
      return t('Зураг устгасан');
    case 'unit_finished':
      return e.detail['complete'] === false ? t('Машиныг дутуу шалгалттай дуусгасан') : t('Машиныг дуусгасан');
    case 'job_finished':
      return t('Ажлыг дуусгасан');
    default:
      return t('Өөрчлөлт хийсэн');
  }
}
