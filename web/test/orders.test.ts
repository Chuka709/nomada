// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { toOrders } from '@/orders/import-rows';
import { changed, toBody, toForm } from '@/orders/order-form';
import { localParts, windowText, zonedIso } from '@/orders/order-time';
import { claimText, conflictText } from '@/orders/DriverActionsDialog';
import { type DriverAction, listDriverActions, type Order, resolveDriverAction, sendOrders } from '@/orders/orders-api';
import { indexPlaces } from '@/orders/place-match';
import { parseCsv, readSheet } from '@/orders/sheet';
import type { Place } from '@/places/places-api';

const UB = 'Asia/Ulaanbaatar';
const place = (id: string, name: string, x: Partial<Place> = {}): Place => ({
  id,
  name,
  location: { lat: 47.9, lon: 106.9 },
  radius_m: 100,
  ...x,
});
const places = indexPlaces([
  place('p1', 'Төв агуулах', { address: 'СХД 1', external_id: 'WH1' }),
  place('p2', 'Дэлгүүр', { address: 'БЗД' }),
  place('p3', 'дэлгүүр', { address: 'ХУД' }),
]);
const csv = (text: string) => toOrders(parseCsv(text), places, UB);

describe('цаг', () => {
  it('байгууллагын бүсээс UTC, буцаад ижил; цагийн шилжилттэй бүс', () => {
    expect(zonedIso('2026-12-24', '09:30', UB)).toBe('2026-12-24T01:30:00.000Z');
    expect(zonedIso('2026-12-24', '09:30', 'Asia/Hovd')).toBe('2026-12-24T02:30:00.000Z');
    expect(zonedIso('2026-07-01', '00:30', 'Europe/Berlin')).toBe('2026-06-30T22:30:00.000Z');
    expect(localParts('2026-12-24T01:30:00.000Z', UB)).toEqual({ date: '2026-12-24', time: '09:30' });
  });
  it('цонхны бичвэр', () => {
    const w = (from: string | null, to: string | null) =>
      windowText({ from: from && zonedIso('2026-12-24', from, UB), to: to && zonedIso('2026-12-24', to, UB) }, UB);
    expect(w('09:00', '12:00')).toBe('2026-12-24 09:00–12:00');
    expect(w('00:00', '23:59')).toBe('2026-12-24');
    expect(w('09:00', null)).toBe('2026-12-24 09:00-аас');
    expect(w(null, '18:00')).toBe('2026-12-24 18:00 хүртэл');
    expect(w(null, null)).toBeNull();
  });
});

describe('цэг таних', () => {
  it('яг таарсныг л; хоёр цэгт таарвал танихгүй', () => {
    expect(places.find('  төв   АГУУЛАХ ')?.id).toBe('p1');
    expect(places.find('wh1')?.id).toBe('p1');
    expect(places.find('СХД 1')?.id).toBe('p1');
    expect(places.find('Төв')).toBeNull();
    expect(places.find('дэлгүүр')).toBeNull();
    expect(places.find('Дэлгүүр (БЗД)')?.id).toBe('p2');
  });
});

describe('Excel, CSV', () => {
  it('загвар файл: огноо, цаг, координат, утас', async () => {
    const file = new Blob([readFileSync('public/templates/nomada-orders.xlsx')]);
    const { rows, ignored } = toOrders(await readSheet(file), places, UB);
    expect(ignored).toEqual([]);
    expect(rows.flatMap((r) => r.errors)).toEqual([]);
    expect(rows[0]).toMatchObject({ n: 2, located: true });
    expect(rows[0]?.body).toEqual({
      external_id: 'ЗХ-001',
      customer: 'Номин супермаркет',
      phone: '99112233',
      goods: 'Ус 0.5 л, 40 хайрцаг',
      weight_kg: 480,
      volume_m3: 0.9,
      note: 'Арын хаалгаар буулгана',
      pickup: { place_id: 'p1' },
      dropoff: {
        address: 'БЗД, 26-р хороо, 14-р байр',
        location: { lat: 47.9184, lon: 106.9502 },
        from: '2026-12-24T01:00:00.000Z',
        to: '2026-12-24T04:00:00.000Z',
      },
    });
    expect(rows[1]).toMatchObject({ located: false, body: { pickup: null } });
    // Байршил мэдэгдэхгүйг илгээхгүй: гараар тавьсан тэмдгийг арчихгүй.
    expect(rows[1]?.body?.dropoff).not.toHaveProperty('location');
  });
  it('CSV: тусгаарлагч, хашилт, байхгүй багана илгээгдэхгүй, өдөржин, цагийн муж', () => {
    const { rows, ignored } = csv(
      'Хүргэх хаяг;Огноо;Цаг;Жин;Өнгө\r\n"А ""1"";\nБ";2026.12.24;;"1 200,5";улаан\r\nТөв агуулах;24.12.2026;9:00-12:30;"1,200 кг";\r\n',
    );
    expect(ignored).toEqual(['Өнгө']);
    expect(rows[0]?.body).toEqual({
      weight_kg: 1200.5,
      dropoff: {
        address: 'А "1";\nБ',
        from: '2026-12-23T16:00:00.000Z',
        to: '2026-12-24T15:59:00.000Z',
      },
    });
    expect(rows[1]?.body).toEqual({
      weight_kg: 1200,
      dropoff: { place_id: 'p1', from: '2026-12-24T01:00:00.000Z', to: '2026-12-24T04:30:00.000Z' },
    });
  });
  it('буруу мөр: алдаа бүрийг мөрийн дугаартай; таамаглахгүй', () => {
    const { rows } = csv(
      [
        'Код,Хаяг,Огноо,Эхлэх цаг,Дуусах цаг,Жин,Байршил',
        'A,x,12/24/2026,,,,',
        'A,,,9:00,,хүнд,abc',
        'B,x,2026-12-24,12:00,9:00,,',
        'C,x,2026-02-30,25:00,,,',
      ].join('\n'),
    );
    expect(rows.every((r) => r.body === null)).toBe(true);
    expect(rows[0]).toMatchObject({ n: 2, errors: [expect.stringContaining('Огноо буруу: 12/24/2026')] });
    expect(rows[1]?.errors).toEqual([
      'Жин буруу: хүнд',
      'Код 2-р мөртэй давхардсан',
      'Байршил буруу: abc',
      'Цаг бичсэн боловч огноо алга',
      'Хүргэх хаяг алга',
    ]);
    expect(rows[2]?.errors).toEqual(['Эхлэх цаг дуусах цагаас хойш байна']);
    expect(rows[3]?.errors).toHaveLength(2);
  });
  it('толгойгүй, хоосон, .xls, эвдэрсэн файл', async () => {
    expect(() => csv('a,b\n1,2')).toThrow('Хүргэх хаяг');
    expect(() => csv('Хаяг\n')).toThrow('өөр мөр алга');
    await expect(readSheet(new Blob(['\n\n']))).rejects.toThrow('хоосон');
    await expect(readSheet(new Blob([new Uint8Array([0xd0, 0xcf, 0x11])]))).rejects.toThrow('.xls');
    await expect(readSheet(new Blob([new Uint8Array([0x50, 0x4b, 3, 4, 0, 0])]))).rejects.toThrow('гэмтсэн');
  });
});

describe('маягт', () => {
  const order: Order = {
    id: 'o1',
    number: 7,
    external_id: null,
    status: 'new',
    status_at: '',
    attempt: 1,
    customer: 'Бат',
    phone: null,
    goods: null,
    weight_kg: 12.5,
    volume_m3: null,
    note: null,
    pickup: null,
    dropoff: {
      place_id: 'p1',
      name: 'Төв агуулах',
      address: 'СХД 1',
      location: { lat: 1, lon: 2 },
      from: null,
      to: null,
    },
    route: null,
    created_at: '',
  };
  it('өөрчлөөгүй бол хоосон; зөвхөн өөрчилсөн талбар', () => {
    const f = toForm(order, places, UB);
    const before = toBody(f, places, UB).body;
    expect(changed(before, toBody(f, places, UB).body)).toEqual({});
    const after = toBody({ ...f, dropoff: { ...f.dropoff, date: '2026-12-24' } }, places, UB).body;
    expect(changed(before, after)).toEqual({
      dropoff: { place_id: 'p1', from: '2026-12-23T16:00:00.000Z', to: '2026-12-24T15:59:00.000Z' },
    });
  });
  it('цэгийн жагсаалт ачаалагдаагүй байсан ч цэгтэй холбоо алдагдахгүй', () => {
    const none = indexPlaces([]);
    expect(toBody(toForm(order, none, UB), none, UB).body.dropoff).toMatchObject({ place_id: 'p1' });
  });
  it('алдаанууд', () => {
    const f = toForm(null, places, UB);
    expect(toBody(f, places, UB).errors).toEqual({ 'dropoff.text': 'Хаяг эсвэл цэг оруулна уу' });
    const bad = { ...f, weight_kg: 'x', dropoff: { ...f.dropoff, text: 'a', coords: '1', from: '09:00' } };
    expect(Object.keys(toBody(bad, places, UB).errors).sort()).toEqual(['dropoff.coords', 'dropoff.date', 'weight_kg']);
  });
});

it('импортыг шалгах горимоор илгээнэ', async () => {
  const f = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [{ result: 'created', id: null }] }));
  await expect(sendOrders([{ customer: 'x' }], true, f)).resolves.toEqual(['created']);
  expect(f.mock.calls[0]?.[0]).toBe('/api/v1/orders/batch');
  expect(JSON.parse(f.mock.calls[0]?.[1]?.body as string)).toEqual({ items: [{ customer: 'x' }], validate_only: true });
});

describe('жолоочийн зөрчилтэй тэмдэглэл', () => {
  const action: DriverAction = {
    id: 'a/1',
    kind: 'deliver',
    problem: 'status',
    driver: { id: 'd', name: 'Бат' },
    order: { id: 'o', number: 7, address: 'ХУД', status: 'cancelled', status_at: '2026-12-24T01:30:00.000Z' },
    recipient: 'Туяа',
    reason: null,
    note: null,
    photos: [],
    signature: null,
    occurred_at: '2026-12-24T01:00:00.000Z',
    recorded_at: '2026-12-24T03:00:00.000Z',
  };
  it('тайлбар', () => {
    expect(conflictText(action, UB)).toBe('Захиалга 2026-12-24 09:30-д «Цуцалсан» болсон.');
    expect(conflictText({ ...action, problem: 'not_assigned' }, UB)).toContain('оноогдоогүй');
    expect(claimText(action)).toBe('Хүргэсэн');
    expect(claimText({ ...action, kind: 'fail', reason: 'refused' })).toBe('Хүргэж чадаагүй: авахаас татгалзсан');
  });
  it('жагсаалт, шийдвэр', async () => {
    const f = vi.fn<typeof fetch>();
    f.mockResolvedValueOnce(Response.json({ data: [action] }));
    expect(await listDriverActions(f)).toEqual([action]);
    f.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await resolveDriverAction('a/1', 'applied', f);
    expect(f.mock.calls[1]?.[0]).toBe('/api/v1/driver-actions/a%2F1/resolve');
    expect(f.mock.calls[1]?.[1]?.body).toBe('{"resolution":"applied"}');
  });
});
