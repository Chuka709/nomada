import { language, t } from './i18n/t';

// Hermes, хуучин хөтчид `mn` хэл байдаггүй тул нэрийг өөрсдөө бичнэ. Өдрийг байгууллагын цагийн бүсээр.
/** i18n-raw */
const WEEKDAYS = ['Ням', 'Даваа', 'Мягмар', 'Лхагва', 'Пүрэв', 'Баасан', 'Бямба'];

export function dayTitle(now: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .format(now)
    .split('-')
    .map(Number);
  const [y = 1970, m = 1, d = 1] = parts;
  if (language !== 'mn') {
    const text = new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : 'ru-RU', {
      timeZone: timezone,
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    }).format(now);
    return text.charAt(0).toUpperCase() + text.slice(1);
  }
  // i18n-raw
  return `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? ''}, ${m}-р сарын ${d}`;
}

/** `2026-12-24` → «12-р сарын 24», «24 December». */
export function dayMonth(date: string): string {
  const [, m = '', d = ''] = date.split('-');
  // i18n-raw
  if (language === 'mn') return `${Number(m)}-р сарын ${Number(d)}`;
  return new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : 'ru-RU', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'long',
  }).format(Date.parse(date));
}
export const isoDate = (ms: number, timezone: string): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    ms,
  );
/** `2026-12-23` байгууллагын өнөөдрөөс хэд хоногийн зайтай вэ. */
export const dayOffset = (date: string, now: number, timezone: string): number =>
  Math.round((Date.parse(date) - Date.parse(isoDate(now, timezone))) / 86_400_000);
/** «14:55», байгууллагын цагаар. */
export const clock = (iso: string, timezone: string): string =>
  new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hour12: false }).format(
    new Date(iso),
  );
/** «09:00–12:00», «12:00 хүртэл». */
export function windowText(from: string | null, to: string | null, timezone: string): string | null {
  if (from && to) return `${clock(from, timezone)}–${clock(to, timezone)}`;
  if (from) return t('{0}-аас', clock(from, timezone));
  return to ? t('{0} хүртэл', clock(to, timezone)) : null;
}
