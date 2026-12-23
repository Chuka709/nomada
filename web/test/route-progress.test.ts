import { describe, expect, it } from 'vitest';
import { etaNotice, etaText, isLate, stopState, visitText } from '@/routes/route-progress';

const ctx = { date: '2026-12-24', tz: 'Asia/Ulaanbaatar' };
const at = (h: string): string => `2026-12-24T${h}:00.000Z`;
const plan = { leg_m: 0, leg_s: 0, arrive_at: at('01:00'), leave_at: at('01:10'), late: true };
const orders = (...status: ('in_progress' | 'delivered')[]) =>
  status.map((s, i) => ({
    order_id: String(i),
    action: 'dropoff' as const,
    number: i,
    status: s,
    customer: null,
    goods: null,
    weight_kg: null,
    volume_m3: null,
  }));
const gps = (h: string) => ({ at: at(h), source: 'gps' as const });

describe('маршрутын явц', () => {
  it('ирэх цаг: ойр бол минут, хол бол хүрээ, маргааш бол огноотой', () => {
    expect(etaText(at('02:15'), null, ctx)).toBe('≈10:15');
    expect(etaText(at('06:47'), { from: at('06:30'), to: at('07:30') }, ctx)).toBe('14:30–15:30');
    expect(etaText(at('17:00'), { from: at('16:30'), to: at('17:30') }, ctx)).toBe('12-25 00:30–01:30');
    expect(etaText(at('16:00'), { from: at('15:30'), to: at('16:30') }, ctx)).toBe('23:30–12-25 00:30');
  });

  it('цэгийн байдал', () => {
    const s = (arrived: string | null, departed: string | null, ...o: Parameters<typeof orders>) =>
      stopState({
        arrived: arrived ? gps(arrived) : null,
        departed: departed ? gps(departed) : null,
        orders: orders(...o),
      });
    expect(s(null, null, 'in_progress', 'delivered')).toBe('waiting');
    expect(s(null, null, 'delivered')).toBe('closed');
    expect(s('01:00', null, 'in_progress')).toBe('here');
    expect(s('01:00', null, 'delivered')).toBe('left');
    expect(s('01:00', '01:10', 'in_progress')).toBe('left');
  });

  it('хоцролт: гарахаас өмнө төлөвлөгөөгөөр, дараа нь тооцоогоор, ирсэн бол үгүй', () => {
    const s = { plan, eta: null, arrived: null, orders: [] };
    const eta = { arrive_at: at('02:00'), range: null, late: true };
    expect(isLate({ started_at: null }, s)).toBe(true);
    expect(isLate({ started_at: at('00:30') }, s)).toBe(false);
    expect(isLate({ started_at: at('00:30') }, { ...s, eta })).toBe(true);
    expect(isLate({ started_at: at('00:30') }, { ...s, eta, arrived: gps('02:00') })).toBe(false);
  });

  it('ирсэн, явсан: гараар эсэх, 5 минутаас их зөрүү', () => {
    expect(visitText({ arrived: null, departed: null, plan }, ctx)).toBeNull();
    expect(visitText({ arrived: gps('01:04'), departed: null, plan }, ctx)).toBe('09:04 ирсэн');
    const departed = { at: at('01:30'), source: 'user' as const };
    expect(visitText({ arrived: gps('01:12'), departed, plan }, ctx)).toBe(
      '09:12 ирсэн · 09:30 явсан (гараар) · төлөвлөснөөс 12 мин хожуу',
    );
    expect(visitText({ arrived: gps('00:50'), departed: null, plan }, ctx)).toBe(
      '08:50 ирсэн · төлөвлөснөөс 10 мин эрт',
    );
  });

  it('хуучин тооцоог шинэ мэт харуулахгүй', () => {
    const eta = { computed_at: at('02:00'), stale: true, error: null, end_at: null, end_range: null };
    expect(etaNotice({ ...eta, stale: false }, ctx)).toBeNull();
    expect(etaNotice(eta, ctx)).toBe('Ирэх цаг шинэчлэгдэхгүй байна. 10:00-д тооцсон.');
    expect(etaNotice({ ...eta, error: 'position' }, ctx)).toBe(
      'Машины байршил 10 минутаас хуучин. Ирэх цагийг 10:00-д тооцсон.',
    );
    expect(etaNotice({ ...eta, computed_at: null }, ctx)).toBe('Ирэх цагийг тооцож байна…');
  });
});
