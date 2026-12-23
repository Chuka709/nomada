import { describe, expect, it } from 'vitest';
import { assignedText, backdate, expiryOf, initialsOf, toForm, toPatch } from '@/drivers/driver-form';
import { type Assigned, currentByUnit, type Driver, listDrivers, photoUrl } from '@/drivers/drivers-api';
import type { FieldDef } from '@/units/units-list';

const driver: Driver = {
  id: 'd1',
  external_id: null,
  name: 'Бат',
  phone: '99112233',
  licence_number: null,
  licence_classes: ['C', 'B'],
  licence_expires_on: '2027-01-01',
  note: null,
  custom_fields: { blood: 'II' },
  status: 'active',
  photo_id: null,
  group: { id: 'g1', name: 'Хот' },
  assignment: null,
};
const defs: FieldDef[] = [{ key: 'blood', label: 'Цус', type: 'text', options: null, position: 1 }];
const reply = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));

describe('жолоочийн маягт', () => {
  it('зөвхөн өөрчлөгдсөнийг илгээнэ, хоосолсон нь null', () => {
    const start = toForm(driver);
    expect(toPatch(start, start, {}, driver.custom_fields, defs, false)).toEqual({ body: {}, errors: {} });
    expect(toPatch({ ...start, classes: ['B', 'C'] }, start, {}, driver.custom_fields, defs, false).body).toEqual({});
    const next = { ...start, phone: ' ', group: '', classes: ['D', 'B'], licence_expires_on: '' };
    expect(toPatch(next, start, { blood: '' }, driver.custom_fields, defs, false).body).toEqual({
      phone: null,
      group_id: null,
      licence_classes: ['B', 'D'],
      licence_expires_on: null,
      custom_fields: { blood: null },
    });
  });
  it('шинэ жолооч: нэр заавал, хоосон талбар орохгүй', () => {
    const start = toForm(null);
    expect(toPatch(start, start, {}, {}, defs, true)).toEqual({ body: {}, errors: { name: 'Нэр оруулна уу' } });
    expect(toPatch({ ...start, name: ' Дорж ' }, start, { blood: 'I' }, {}, defs, true).body).toEqual({
      name: 'Дорж',
      custom_fields: { blood: 'I' },
    });
  });
});

describe('харагдац', () => {
  it('үнэмлэхийн хугацаа', () => {
    const now = new Date(2026, 11, 23, 23, 30);
    expect(expiryOf(null, now)).toBeNull();
    expect(expiryOf('2026-12-22', now)).toEqual({ level: 'expired', text: 'Хугацаа дууссан' });
    expect(expiryOf('2026-12-23', now)).toEqual({ level: 'soon', text: 'Өнөөдөр дуусна' });
    expect(expiryOf('2027-01-22', now)).toEqual({ level: 'soon', text: '30 хоног үлдсэн' });
    expect(expiryOf('2027-01-23', now)).toEqual({ level: 'ok', text: '2027-01-23' });
  });
  it('нэрийн эхний үсэг', () => {
    expect(['Бат', 'бат-эрдэнэ ганзориг', ' ', 'А Б В'].map(initialsOf)).toEqual(['Б', 'БГ', '?', 'АБ']);
  });
  it('оноосны мэдэгдэл', () => {
    const named = (id: string, name: string) => ({ id, name });
    const base: Assigned = {
      id: 'a',
      driver: { id: 'd1', name: 'Бат', phone: null, photo_id: null },
      unit: { id: 'u2', name: '6000', plate_number: null },
      started_at: '2026-12-23T00:00:00Z',
      ended_at: null,
      source: 'manual',
      replaced: [],
    };
    expect(assignedText(base)).toBe('Бат 6000 машинд оноогдлоо.');
    const replaced = [
      { driver: named('d1', 'Бат'), unit: named('u1', '2885') },
      { driver: named('d2', 'Дорж'), unit: named('u2', '6000') },
      { driver: named('d2', 'Дорж'), unit: named('u2', '6000') },
    ];
    expect(assignedText({ ...base, replaced })).toBe(
      'Бат 6000 машинд оноогдлоо. Чөлөөлөгдсөн жолооч: Дорж. Өмнөх машин: 2885.',
    );
  });
  it('нөхөж бүртгэх цаг', () => {
    const now = new Date('2026-12-23T12:00:00Z');
    expect(backdate('', now)).toEqual({ error: 'Огноо, цаг оруулна уу' });
    expect(backdate('2027-01-01T00:00', now)).toHaveProperty('error');
    expect(backdate('2026-09-01T00:00', now)).toHaveProperty('error');
    expect(backdate('2026-12-20T08:00', now)).toEqual({ iso: new Date('2026-12-20T08:00').toISOString() });
  });
});

describe('API', () => {
  it('таб, хайлтын query; зургийн хаяг', async () => {
    const seen: string[] = [];
    const f = ((url: string) => {
      seen.push(url);
      return reply({ data: [driver], next_cursor: null });
    }) as unknown as typeof fetch;
    await listDrivers('licence', ' бат ', 'c1', f);
    await listDrivers('archived', '', null, f);
    expect(seen).toEqual([
      '/api/v1/drivers?limit=100&licence_expires_within=30&q=%D0%B1%D0%B0%D1%82&after=c1',
      '/api/v1/drivers?limit=100&status=archived',
    ]);
    expect(photoUrl(driver)).toBeNull();
    expect(photoUrl({ id: 'd1', photo_id: 'p' })).toBe('/api/v1/drivers/d1/photo?v=p');
  });
  it('одоогийн оноолтыг бүх хуудсаар цуглуулна', async () => {
    const a = (id: string, unit: string) => ({
      id,
      driver: { id: 'd1', name: 'Бат', phone: null, photo_id: null },
      unit: { id: unit, name: unit, plate_number: null },
      started_at: '2026-12-23T00:00:00Z',
      ended_at: null,
      source: 'manual',
    });
    const f = ((url: string) =>
      url.includes('after=n')
        ? reply({ data: [a('2', 'u2')], next_cursor: null })
        : reply({ data: [a('1', 'u1')], next_cursor: 'n' })) as unknown as typeof fetch;
    expect([...(await currentByUnit(f)).keys()]).toEqual(['u1', 'u2']);
  });
});
