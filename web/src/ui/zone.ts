// Цагийн бүс (M09). Хоёр төрөл: хэрэглэгчийнх — дэлгэцийн цаг, «өнөөдөр»; байгууллагынх — тайлан, захиалга, маршрутын өдөр.
// Утгыг cookie-д хадгална: хуудасны эхний зурагдалтаас зөв цагаар гарна. Нэвтрэхэд сервер, дараа нь `/v1/me` бүрт шинэчлэгдэнэ.
import { t } from '@/i18n/t';

export const ZONE_COOKIE = 'nomada_zone';
export const ZONE_MAX_AGE_SEC = 365 * 86_400;

export interface Zones {
  user: string;
  tenant: string;
}

const pad = (n: number): string => String(n).padStart(2, '0');
const formats = new Map<string, Intl.DateTimeFormat>();
function zoned(tz: string): Intl.DateTimeFormat {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formats.set(tz, f);
  }
  return f;
}
/** `2026-12-14 08:00:05` — `tz`-ийн цагаар; буруу хугацаа бол хоосон. */
export function dateTime(ms: number, tz: string): string {
  if (Number.isNaN(ms)) return '';
  const p: Record<string, string> = {};
  for (const x of zoned(tz).formatToParts(ms)) p[x.type] = x.value;
  return `${p.year ?? ''}-${p.month ?? ''}-${p.day ?? ''} ${p.hour ?? ''}:${p.minute ?? ''}:${p.second ?? ''}`;
}
/** UTC-ээс хэдэн миллисекунд түрүүлж яваа. */
export const zoneOffset = (ms: number, tz: string): number => {
  const whole = Math.floor(ms / 1000) * 1000;
  return Date.parse(`${dateTime(whole, tz).replace(' ', 'T')}Z`) - whole;
};
/** `2026-12-24`, `09:30` (`tz`-ийн цаг) → UTC мс; буруу бол NaN. */
export function zonedMs(date: string, time: string, tz: string): number {
  const want = Date.parse(`${date}T${time}Z`);
  if (Number.isNaN(want)) return NaN;
  let ms = want;
  // Хоёр удаа: цагийн шилжилтийн ойролцоо эхний зөрүү өөр байж болно.
  for (let i = 0; i < 2; i += 1) ms = want - zoneOffset(ms, tz);
  return ms;
}
/** `datetime-local` талбарын утга (`2026-12-24T09:30`, заримдаа секундтэй) → UTC мс; буруу бол NaN. */
export function inputMs(value: string, tz: string): number {
  const [date = '', time = ''] = value.split('T');
  return zonedMs(date, time.length === 5 ? `${time}:00` : time, tz);
}
/** `2026-12-24` + n хоног. */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return `${String(d.getUTCFullYear())}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function isZone(tz: string): boolean {
  try {
    zoned(tz);
    return true;
  } catch {
    return false;
  }
}
export const zoneCookie = (z: Zones): string => `${z.user}|${z.tenant}`;
/** Cookie-ийн утга → бүс; гэмтсэн, танигдахгүй бол `null`. */
export function parseZones(raw: string | undefined): Zones | null {
  const [user = '', tenant = ''] = (raw ?? '').split('|');
  return user && tenant && isZone(user) && isZone(tenant) ? { user, tenant } : null;
}

let known: Zones | null = null;
function zones(): Zones | null {
  if (known || typeof document === 'undefined') return known;
  const raw = document.cookie.split('; ').find((c) => c.startsWith(`${ZONE_COOKIE}=`));
  try {
    known = parseZones(raw && decodeURIComponent(raw.slice(ZONE_COOKIE.length + 1)));
  } catch {
    // Гэмтсэн cookie: `/v1/me` ирэхэд дахин бичигдэнэ.
  }
  return known;
}
export const browserZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;
/** Мэдэгдтэл компьютерийнх (админ вэбд үргэлж). */
export const userZone = (): string => zones()?.user ?? browserZone();
export const tenantZone = (): string => zones()?.tenant ?? browserZone();

export function rememberZones(z: Zones): void {
  if (!isZone(z.user) || !isZone(z.tenant)) return;
  known = z;
  const secure = window.location.protocol === 'https:' ? '; secure' : '';
  document.cookie = `${ZONE_COOKIE}=${encodeURIComponent(zoneCookie(z))}; path=/; max-age=${String(ZONE_MAX_AGE_SEC)}; samesite=lax${secure}`;
}

const NAMES: Record<string, string> = { 'Asia/Ulaanbaatar': t('Улаанбаатар'), 'Asia/Hovd': t('Ховд') };
export const MONGOLIA: readonly string[] = Object.keys(NAMES);
/** «UTC+8», «UTC+5:30»; хөтөч танихгүй бүс бол нэр нь. */
export function offsetText(tz: string, now: number): string {
  if (!isZone(tz)) return tz;
  const m = Math.round(zoneOffset(now, tz) / 60_000);
  const [h, rest] = [Math.floor(Math.abs(m) / 60), Math.abs(m) % 60];
  return `UTC${m < 0 ? '−' : '+'}${String(h)}${rest ? `:${pad(rest)}` : ''}`;
}
/** «Ховд», «Asia/Tokyo» → «Tokyo». */
export const zoneName = (tz: string): string => NAMES[tz] ?? (tz.split('/').at(-1) ?? tz).replaceAll('_', ' ');
export const zoneLabel = (tz: string, now: number): string => `${zoneName(tz)} (${offsetText(tz, now)})`;
/** Монголоос бусад бүс, зөрүүгээр эрэмбэлсэн. */
export function otherZones(now: number): string[] {
  return Intl.supportedValuesOf('timeZone')
    .filter((z) => !MONGOLIA.includes(z) && isZone(z))
    .map((z) => ({ z, at: zoneOffset(now, z) }))
    .sort((a, b) => a.at - b.at || a.z.localeCompare(b.z))
    .map((x) => x.z);
}
