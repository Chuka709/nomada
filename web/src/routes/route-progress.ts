// Явж буй маршрутын цэг, ирэх цагийг үгээр. Сүлжээ, DOM-гүй.
import { t } from '@/i18n/t';
import { clock, duration } from './route-draft';
import type { Range, Route, RouteStop } from './routes-api';

type Ctx = { date: string; tz: string };
/** Хол бол нэг цагийн хүрээ, ойр бол «≈10:15». */
export function etaText(at: string, range: Range, { date, tz }: Ctx): string {
  if (!range) return `≈${clock(at, date, tz)}`;
  const [from, to] = [clock(range.from, date, tz), clock(range.to, date, tz)];
  // Өдөр нь ижил бол огноог давтахгүй: «12-25 14:30–15:30».
  return `${from}–${from.slice(0, -5) === to.slice(0, -5) ? to.slice(-5) : to}`;
}

export type StopState = 'waiting' | 'here' | 'left' | 'closed';
const CLOSED = ['delivered', 'failed', 'cancelled'];
/** `closed` — GPS ирснийг нь мэдээгүй ч бүх захиалга нь дууссан. */
export function stopState(s: Pick<RouteStop, 'arrived' | 'departed' | 'orders'>): StopState {
  if (s.departed) return 'left';
  const closed = s.orders.every((o) => CLOSED.includes(o.status));
  if (s.arrived) return closed ? 'left' : 'here';
  return closed ? 'closed' : 'waiting';
}
export const STOP_STATE: Record<StopState, string> = {
  waiting: t('очоогүй'),
  here: t('одоо энд байна'),
  left: t('очсон'),
  closed: t('дууссан'),
};

export const isLate = (
  r: Pick<Route, 'started_at'>,
  s: Pick<RouteStop, 'plan' | 'eta' | 'arrived' | 'orders'>,
): boolean => {
  if (!r.started_at) return s.plan?.late ?? false;
  return s.arrived === null && (s.eta?.late ?? false);
};
/** «09:42 ирсэн · 09:55 явсан · төлөвлөснөөс 12 мин хожуу» */
export function visitText(s: Pick<RouteStop, 'arrived' | 'departed' | 'plan'>, { date, tz }: Ctx): string | null {
  if (!s.arrived) return null;
  const by = (v: NonNullable<RouteStop['arrived']>): string => (v.source === 'user' ? t(' (гараар)') : '');
  const parts = [t('{0} ирсэн{1}', clock(s.arrived.at, date, tz), by(s.arrived))];
  if (s.departed) parts.push(t('{0} явсан{1}', clock(s.departed.at, date, tz), by(s.departed)));
  if (s.plan) {
    const diff = (Date.parse(s.arrived.at) - Date.parse(s.plan.arrive_at)) / 1000;
    // Төлөвлөгөө өөрөө ойролцоо: хэдхэн минутын зөрүүг хэлэхгүй.
    if (Math.abs(diff) >= 300)
      parts.push(diff > 0 ? t('төлөвлөснөөс {0} хожуу', duration(diff)) : t('төлөвлөснөөс {0} эрт', duration(-diff)));
  }
  return parts.join(' · ');
}

const REASON = {
  position: t('Машины байршил 10 минутаас хуучин'),
  unavailable: t('Замын үйлчилгээ хариу өгсөнгүй'),
  no_route: t('Машинаас цэг хүрэх зам олдсонгүй'),
} as const;
/** Ирэх цагийн тооцоо шинэ биш бол яагаад, хэзээнийх болох. */
export function etaNotice(eta: NonNullable<Route['eta']>, { date, tz }: Ctx): string | null {
  if (!eta.stale) return null;
  const at = eta.computed_at && clock(eta.computed_at, date, tz);
  if (!eta.error) return at ? t('Ирэх цаг шинэчлэгдэхгүй байна. {0}-д тооцсон.', at) : t('Ирэх цагийг тооцож байна…');
  return `${REASON[eta.error]}. ${at ? t('Ирэх цагийг {0}-д тооцсон.', at) : t('Ирэх цагийг тооцож чадахгүй байна.')}`;
}
/** Дараагийн очих цэг: тооцоотой эхнийх. */
export const nextStop = (r: Route): RouteStop | null => r.stops.find((s) => s.eta !== null) ?? null;
