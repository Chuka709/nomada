import { describe, expect, it, vi } from 'vitest';
import type { Order, Stop } from '@/orders/orders-api';
import {
  addOrder,
  canRoute,
  clock,
  type Draft,
  type DraftStop,
  duration,
  fromRoute,
  km,
  load,
  moveStop,
  removeOrder,
  shiftDate,
  toInput,
  toPreview,
} from '@/routes/route-draft';
import { listRoutes, type Route } from '@/routes/routes-api';

const TZ = 'Asia/Ulaanbaatar';
const stop = (lon: number | null, address = 'хаяг'): Stop => ({
  place_id: null,
  name: null,
  address,
  location: lon === null ? null : { lat: 47.9, lon },
  from: null,
  to: null,
});
const order = (id: string, dropoff: Stop, pickup: Stop | null = null, x: Partial<Order> = {}): Order => ({
  id,
  number: Number(id),
  external_id: null,
  status: 'new',
  status_at: '',
  attempt: 1,
  customer: null,
  phone: null,
  goods: null,
  weight_kg: 10,
  volume_m3: null,
  note: null,
  pickup,
  dropoff,
  route: null,
  created_at: '',
  ...x,
});
const plan = (orders: Order[]): DraftStop[] => orders.reduce<DraftStop[]>(addOrder, []);
const show = (stops: readonly DraftStop[] | null) =>
  stops?.map((s) => s.orders.map((o) => `${o.order_id}${o.action === 'pickup' ? '+' : '-'}`).join(' '));
const depot = stop(106.8);

describe('маршрутын төлөвлөлт', () => {
  it('нэг агуулах, нэг хаягийг нэг цэгт нэгтгэнэ; буулгах нь ачихаас хойш', () => {
    const stops = plan([order('1', stop(106.9), depot), order('2', stop(107), depot), order('3', stop(106.9))]);
    expect(show(stops)).toEqual(['1+ 2+', '1- 3-', '2-']);
    // Эхлээд хүргэсэн газраасаа дараа нь ачих захиалга: буулгах цэг нь түүний өмнөх цэгт нэгтгэгдэхгүй.
    expect(show(plan([order('1', stop(106.9)), order('2', stop(107)), order('3', stop(106.9), stop(107))]))).toEqual([
      '1-',
      '2- 3+',
      '3-',
    ]);
    expect(addOrder(stops, order('1', stop(106.9), depot))).toHaveLength(3);
  });

  it('байршилгүй захиалга орохгүй; замд гарсан цэгт нэгтгэхгүй', () => {
    expect(canRoute(order('1', stop(null)))).toBe(false);
    expect(canRoute(order('1', stop(107), stop(null)))).toBe(false);
    expect(plan([order('1', stop(null))])).toEqual([]);
    const gone = plan([order('1', stop(107), null, { status: 'delivered' })]);
    expect(show(addOrder(gone, order('2', stop(107))))).toEqual(['1-', '2-']);
  });

  it('зөөх, хасах', () => {
    const stops = plan([order('1', stop(106.9), depot), order('2', stop(107))]);
    expect(show(moveStop(stops, 2, 0))).toEqual(['2-', '1+', '1-']);
    expect(show(moveStop(stops, 0, 2))).toBeUndefined();
    expect(moveStop(stops, 0, 3)).toBeNull();
    expect(show(removeOrder(stops, '1'))).toEqual(['2-']);
  });

  it('ачаа: ачих, буулгахыг хоёр тоолохгүй, цуцалсныг оруулахгүй', () => {
    const stops = plan([
      order('1', stop(106.9), depot),
      order('2', stop(107)),
      order('3', stop(108), null, { status: 'cancelled' }),
    ]);
    expect(load(stops)).toEqual({ count: 2, weight_kg: 20, volume_m3: null });
  });

  it('илгээх хэлбэр: байгууллагын цаг → UTC, хувилбар, байгаа цэгийн id', () => {
    const route = {
      id: 'r',
      unit: { id: 'u', name: 'A' },
      date: '2026-12-24',
      status: 'planned',
      start_at: '2026-12-24T00:30:00.000Z',
      start: null,
      return_to_start: false,
      note: null,
      version: 3,
      plan: null,
      plan_error: null,
      started_at: null,
      finished_at: null,
      eta: null,
      stops: [
        {
          id: 's',
          name: null,
          address: 'x',
          location: { lat: 47.9, lon: 107 },
          service_min: 5,
          window: { from: null, to: null },
          plan: null,
          arrived: null,
          departed: null,
          out_of_order: false,
          eta: null,
          orders: [
            {
              order_id: '1',
              action: 'dropoff',
              number: 1,
              status: 'assigned',
              customer: null,
              goods: null,
              weight_kg: null,
              volume_m3: null,
            },
          ],
        },
      ],
    } satisfies Route;
    const d: Draft = fromRoute(route, TZ);
    expect(d).toMatchObject({ date: '2026-12-24', time: '08:30' });
    const next = { ...d, stops: addOrder(d.stops, order('2', stop(108))) };
    const stops = [
      { id: 's', service_min: 5, orders: [{ order_id: '1', action: 'dropoff' }] },
      { service_min: 10, orders: [{ order_id: '2', action: 'dropoff' }] },
    ];
    const shape = { start_at: '2026-12-24T00:30:00.000Z', start: null, return_to_start: false, stops };
    expect(toInput(next, TZ)).toEqual({ ...shape, unit_id: 'u', note: null, version: 3 });
    expect(toPreview(next, TZ)).toEqual({ ...shape, route_id: 'r', unit_id: 'u' });
  });

  it('хэмжээ, цаг', () => {
    expect([duration(59 * 60), duration(3600), duration(12_000)]).toEqual(['59 мин', '1 ц', '3 ц 20 мин']);
    expect([km(850), km(12_400), km(1_234_567)]).toEqual(['0.9 км', '12 км', '1 235 км']);
    expect(clock('2026-12-24T01:00:00Z', '2026-12-24', TZ)).toBe('09:00');
    expect(clock('2026-12-24T17:00:00Z', '2026-12-24', TZ)).toBe('12-25 01:00');
    expect(shiftDate('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('жагсаалтын бүх хуудсыг уншина', async () => {
    const pages = [
      { data: [], next_cursor: 'c' },
      { data: [], next_cursor: null },
    ];
    const f = vi.fn(() => Promise.resolve(Response.json(pages.shift())));
    expect(await listRoutes('2026-12-24', f)).toEqual([]);
    expect(f.mock.calls.map((c) => String((c as unknown[])[0]))).toEqual([
      expect.stringContaining('date=2026-12-24&limit=100'),
      expect.stringContaining('after=c'),
    ]);
  });
});
