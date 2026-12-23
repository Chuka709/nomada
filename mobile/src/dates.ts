// Hermes, хуучин хөтчид `mn` хэл байдаггүй тул нэрийг өөрсдөө бичнэ. Өдрийг байгууллагын цагийн бүсээр.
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
  return `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? ''}, ${m}-р сарын ${d}`;
}
