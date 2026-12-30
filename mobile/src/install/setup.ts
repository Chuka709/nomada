// Төхөөрөмжийг Nomada руу чиглүүлэх SMS команд (M08). Командыг API өгнө; энд нэр, APN нөхөх.
import { t } from '@/i18n/t';

export const TITLES: Record<string, string> = {
  apn: t('SIM-ийн APN'),
  server: t('Nomada-гийн серверийн хаяг'),
  backup: t('Нөөц сервер'),
  gprs: t('Дата холболтыг асаах'),
  timezone: t('Цагийг UTC болгох'),
  interval: t('Байршил илгээх завсар'),
  interval_on: t('Илгээх завсар, асаалттай үед'),
  interval_off: t('Илгээх завсар, унтраалттай үед'),
  check: t('Тохиргоог буцааж шалгах'),
};
/** API шинэ алхам нэмбэл команд нь нэргүй ч харагдана. */
export const stepTitle = (key: string): string => TITLES[key] ?? t('Нэмэлт тохиргоо');

const APN = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,61}[A-Za-z0-9])?$/;
export const validApn = (apn: string): boolean => APN.test(apn.trim());

/** Илгээхэд бэлэн команд. APN дутуу, хаяг тохируулаагүй бол `null`: хагас командыг хуулуулахгүй. */
export function readyCommand(command: string | null, apn: string): string | null {
  if (command === null) return null;
  if (!command.includes('{apn}')) return command;
  return validApn(apn) ? command.replace('{apn}', apn.trim()) : null;
}
