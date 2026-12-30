// Эхлэх алхам (`GET /v1/onboarding`): сервер бодит өгөгдлөөс тооцно.
import { t } from '@/i18n/t';
import { z } from 'zod';
import { call, parse } from '@/geofences/geofence-api';

export const STEP_KEYS = ['units', 'devices', 'data', 'users', 'geofences', 'alert_rules', 'drivers'] as const;
export type StepKey = (typeof STEP_KEYS)[number];
const Steps = z.object({ data: z.array(z.object({ key: z.string(), done: z.boolean().nullable() })) });
export interface Step {
  key: StepKey;
  done: boolean | null;
}

const isKey = (k: string): k is StepKey => (STEP_KEYS as readonly string[]).includes(k);
export async function getSteps(fetchFn: typeof fetch = fetch): Promise<Step[]> {
  const { data } = parse(Steps, await call('onboarding', {}, fetchFn));
  // Шинэ API-ийн танихгүй алхмыг алгасна.
  return data.flatMap(({ key, done }) => (isKey(key) ? [{ key, done }] : []));
}

export const STEP: Record<StepKey, { title: string; why: string; action: string; href: string; help: string }> = {
  units: {
    title: t('Машинаа бүртгэх'),
    why: t('Нэгээр нь эсвэл Excel файлаас олноор нь.'),
    action: t('Машин бүртгэх'),
    href: '/units/new',
    help: 'add-vehicle',
  },
  devices: {
    title: t('GPS төхөөрөмж холбох#алхам'),
    why: t('Машин дээрээ IMEI дугаарыг бүртгэж, төхөөрөмжөө SMS-ээр тохируулна.'),
    action: t('Машинаа сонгох'),
    href: '/units',
    help: 'install-device',
  },
  data: {
    title: t('Эхний мэдээлэл ирэхийг харах'),
    why: t('Машинаа асааж, задгай газар гаргана. Ихэвчлэн хэдхэн минут болно.'),
    action: t('Холболт шалгах'),
    href: '/units/silent',
    help: 'no-data',
  },
  users: {
    title: t('Ажилтнаа урих'),
    why: t('Хүн бүр өөрийн эрхээр нэвтэрч, зөвхөн хэрэгтэй машинаа харна.'),
    action: t('Хэрэглэгч урих'),
    href: '/settings/users',
    help: 'users',
  },
  geofences: {
    title: t('Эхний геозоноо зурах'),
    why: t('Агуулах, уурхай, хориотой бүсээ тэмдэглэнэ.'),
    action: t('Геозон зурах'),
    href: '/geofences',
    help: 'geofences',
  },
  alert_rules: {
    title: t('Анхааруулга тохируулах'),
    why: t('Хурд хэтрэх, бүсээс гарах, холболт тасрахыг шууд мэднэ.'),
    action: t('Дүрэм нэмэх'),
    href: '/settings/alert-rules',
    help: 'alert-rules',
  },
  drivers: {
    title: t('Жолооч бүртгэх'),
    why: t('Аль машиныг хэн жолоодсон нь түүх, тайланд үлдэнэ.'),
    action: t('Жолооч нэмэх'),
    href: '/drivers',
    help: 'drivers',
  },
};

/** Одоо хийх алхам: эхний хийгдээгүй. Тодорхойгүйг хийгдээгүйд тооцохгүй. */
export const nextStep = (steps: readonly Step[]): Step | undefined => steps.find((s) => s.done === false);
export const doneCount = (steps: readonly Step[]): number => steps.filter((s) => s.done).length;

// Газрын зургийн картыг нуусан, эсвэл бүгдийг хийсэн бол дахин асуухгүй.
const key = (user: string): string => `nomada.start:${user}`;
export function cardClosed(user: string): boolean {
  try {
    return localStorage.getItem(key(user)) !== null;
  } catch {
    return false;
  }
}
export function closeCard(user: string): void {
  try {
    localStorage.setItem(key(user), 'closed');
  } catch {
    // Хадгалах боломжгүй хөтөч: дараагийн удаад дахин гарна.
  }
}
