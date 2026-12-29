// Төхөөрөмжийг Nomada руу чиглүүлэх SMS команд (M08). Командыг API өгнө; энд нэр, APN нөхөх.
export const TITLES: Record<string, string> = {
  apn: 'SIM-ийн APN',
  server: 'Nomada-гийн серверийн хаяг',
  backup: 'Нөөц сервер',
  gprs: 'Дата холболтыг асаах',
  timezone: 'Цагийг UTC болгох',
  interval: 'Байршил илгээх завсар',
  interval_on: 'Илгээх завсар, асаалттай үед',
  interval_off: 'Илгээх завсар, унтраалттай үед',
  check: 'Тохиргоог буцааж шалгах',
};
/** API шинэ алхам нэмбэл команд нь нэргүй ч харагдана. */
export const stepTitle = (key: string): string => TITLES[key] ?? 'Нэмэлт тохиргоо';

const APN = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,61}[A-Za-z0-9])?$/;
export const validApn = (apn: string): boolean => APN.test(apn.trim());

/** Илгээхэд бэлэн команд. APN дутуу, хаяг тохируулаагүй бол `null`: хагас командыг хуулуулахгүй. */
export function readyCommand(command: string | null, apn: string): string | null {
  if (command === null) return null;
  if (!command.includes('{apn}')) return command;
  return validApn(apn) ? command.replace('{apn}', apn.trim()) : null;
}
