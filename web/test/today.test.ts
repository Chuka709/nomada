import { describe, expect, it } from 'vitest';
import { Alert } from '../src/alerts/alerts-api';
import { Driver } from '../src/drivers/drivers-api';
import { GeofencesError } from '../src/geofences/geofence-api';
import { Order } from '../src/orders/orders-api';
import {
  alertItems,
  documentItems,
  type Item,
  licenceItems,
  lostItems,
  orderItems,
  readAll,
  sections,
  silentItems,
} from '../src/today/today';
import { afterError, type Source } from '../src/today/use-source';
import { UnitDocument } from '../src/units/documents-api';
import { StatesForbiddenError, TenantBlockedError } from '../src/units/load-states';
import type { SilentUnit } from '../src/units/silent-api';
import { UnitState } from '../src/units/unit-state';
import { buildRows } from '../src/units/units-list';

const NOW = Date.parse('2026-12-31T06:00:00Z');
const HOUR = 3_600_000;
const iso = (ms: number): string => new Date(ms).toISOString();
const id = (n: number): string => `019b0000-0000-7000-8000-${String(n).padStart(12, '0')}`;

describe('Өнөөдөр: анхаарах зүйлс', () => {
  it('холбоо тасарсан: зөвхөн явж байсан, хоногоос доош', () => {
    const state = (n: number, agoH: number, speed: number, online = false): UnitState =>
      UnitState.parse({
        unit_id: id(n),
        device_time: iso(NOW - agoH * HOUR),
        position: { lat: 47.9, lon: 106.9, speed_kmh: speed, course_deg: null },
        moving: false,
        connection: { status: online ? 'online' : 'offline', last_message_at: iso(NOW - agoH * HOUR) },
      });
    const states = [state(1, 3, 60), state(2, 3, 0), state(3, 30, 60), state(4, 0, 60, true)];
    const rows = buildRows(
      [1, 2, 3, 4, 5].map((n) => ({ id: id(n), name: `Машин ${String(n)}` })),
      states,
    );
    const items = lostItems(rows, states, NOW);
    expect(items.map((i) => i.title)).toEqual(['Машин 1']);
    expect(items[0]?.text).toContain('3 цаг');

    // Ердийн тасралт яаралтай биш; хугацаа хэтэрсэн эсвэл өмнөх тасралтынх бол яаралтай хэвээр.
    const gap = {
      unit_id: id(1),
      silent_since: iso(NOW - 3 * HOUR),
      kind: 'usual' as const,
      typical_s: 2400,
      overdue: false,
    };
    const [usual] = lostItems(rows, states, NOW, [gap]);
    expect(usual).toMatchObject({ level: 'low', text: expect.stringContaining('ихэвчлэн 40 мин тасардаг') as string });
    expect(lostItems(rows, states, NOW, [{ ...gap, overdue: true }])[0]?.level).toBe('high');
    const [older] = lostItems(rows, states, NOW, [{ ...gap, silent_since: iso(NOW - 9 * HOUR) }]);
    expect(older).toMatchObject({ level: 'high', text: items[0]?.text });
  });

  it('анхааруулга: машин, дүрмээр нэгтгэж, сүүлийнхийг нээнэ; дахин тооцсон нь орохгүй', () => {
    const alert = (n: number, agoH: number, more: object = {}): Alert =>
      Alert.parse({
        id: id(n),
        rule_id: 'speed',
        rule_name: 'Хурд',
        severity: 'warning',
        unit: { id: id(100), name: 'Машин 1', plate_number: null, type: 'car', icon: null, color: null },
        started_at: iso(NOW - agoH * HOUR),
        fired_at: iso(NOW - agoH * HOUR),
        ended_at: null,
        location: null,
        max_speed_kmh: null,
        late: false,
        acknowledged_at: null,
        acknowledged_by: null,
        assignee: null,
        ...more,
      });
    const items = alertItems(
      [
        alert(1, 2),
        alert(2, 1),
        alert(3, 3),
        alert(4, 1, { recomputed: true }),
        alert(5, 1, { rule_id: 'sos', severity: 'critical' }),
      ],
      NOW,
    );
    expect(items.map((i) => [i.level, i.href])).toEqual([
      ['medium', `/alerts?id=${id(2)}`],
      ['high', `/alerts?id=${id(5)}`],
    ]);
    expect(items[0]?.text).toContain('3 удаа');
  });

  it('захиалга: зөвхөн хоцорсон, залгах дугаартай', () => {
    const order = (n: number, to: string | null, status = 'in_progress'): Order =>
      Order.parse({
        id: id(n),
        number: n,
        external_id: null,
        status,
        status_at: iso(NOW),
        attempt: 1,
        customer: 'Номин',
        phone: '99112233',
        goods: null,
        weight_kg: null,
        volume_m3: null,
        note: null,
        pickup: null,
        dropoff: { place_id: null, name: null, address: 'Сансар', location: null, from: null, to },
        route: null,
        created_at: iso(NOW),
      });
    const items = orderItems(
      [
        order(1, iso(NOW - 2 * HOUR)),
        order(2, iso(NOW + HOUR)),
        order(3, null),
        order(4, iso(NOW - HOUR), 'delivered'),
      ],
      NOW,
    );
    expect(items.map((i) => i.key)).toEqual([`order-${id(1)}`]);
    expect(items[0]?.phone).toEqual({ label: '9911-2233', href: 'tel:99112233' });
  });

  it('үнэмлэх: дууссан ч машинтай бол яаралтай, машингүй бол орохгүй', () => {
    const driver = (n: number, day: string, assigned = true): Driver =>
      Driver.parse({
        id: id(n),
        external_id: null,
        name: `Жолооч ${String(n)}`,
        phone: null,
        licence_number: null,
        licence_classes: [],
        licence_expires_on: day,
        note: null,
        custom_fields: {},
        status: 'active',
        photo_id: null,
        group: null,
        assignment: assigned ? { id: id(50), started_at: iso(NOW), unit: null } : null,
      });
    const items = licenceItems(
      [driver(1, '2026-12-01'), driver(2, '2026-12-01', false), driver(3, '2027-01-05'), driver(4, '2027-01-25')],
      NOW,
    );
    expect(items.map((i) => [i.title, i.level])).toEqual([
      ['Жолооч 1', 'high'],
      ['Жолооч 3', 'low'],
    ]);
  });

  it('баримт: өнөөдөр дуусах нь анхаарах, 14 хоногоос хол нь орохгүй', () => {
    const doc = (n: number, days: number | null): UnitDocument =>
      UnitDocument.parse({
        id: id(n),
        unit: { id: id(100), name: 'Машин 1', plate_number: null, type: 'car', icon: null, color: null },
        kind: 'insurance',
        title: null,
        number: null,
        issuer: null,
        issued_on: null,
        expires_on: null,
        note: null,
        state: 'expiring',
        days_left: days,
        files: [],
      });
    expect(documentItems([doc(1, 0), doc(2, 10), doc(3, 20), doc(4, null)]).map((i) => i.level)).toEqual([
      'medium',
      'low',
    ]);
  });

  it('чимээгүй машин: тоогоор нэгтгэнэ', () => {
    const units = [{ never: true }, { never: false }, { never: true }] as SilentUnit[];
    expect(silentItems(units).map((i) => [i.kind, i.title])).toEqual([
      ['silent', '1 машин'],
      ['never', '2 машин'],
    ]);
    expect(silentItems([])).toEqual([]);
  });

  it('хэсэг: төрөл бүрээс эхний 3, үлдсэн нь нэг мөр; яаралтай нь эхэнд', () => {
    const item = (kind: Item['kind'], level: Item['level'], rank: number): Item => ({
      key: `${kind}${String(rank)}`,
      kind,
      level,
      rank,
      title: '',
      text: '',
      href: '',
      action: '',
    });
    const out = sections([
      item('document', 'low', 1),
      ...[5, 4, 3, 2, 1].map((r) => item('order', 'high', r)),
      item('lost', 'high', 9),
    ]);
    expect(out.map((s) => s.level)).toEqual(['high', 'low']);
    expect(out[0]?.items.map((i) => i.key)).toEqual(['lost9', 'order1', 'order2', 'order3']);
    expect(out[0]?.more).toEqual([{ kind: 'order', text: 'Өөр 2 захиалга хоцорсон', href: '/orders' }]);
  });
});

describe('Өнөөдөр: хуудаслалт', () => {
  it('cursor дуустал уншина, төгсгөлгүй cursor-т зогсоно', async () => {
    const pages = [
      { data: [1, 2], next_cursor: 'a' },
      { data: [3], next_cursor: null },
    ];
    expect(await readAll((after) => Promise.resolve(pages[after ? 1 : 0] ?? { data: [], next_cursor: null }))).toEqual([
      1, 2, 3,
    ]);
    expect(await readAll(() => Promise.resolve({ data: [1], next_cursor: 'x' }))).toHaveLength(10);
  });
});

describe('Өнөөдөр: эх сурвалжийн алдаа', () => {
  const ready: Source<number> = { state: 'ready', data: 1, at: 1, failed: false };
  it('эрхгүй бол нуух, гацсан бол мэдэгдэх, түр алдаанд өмнөх өгөгдлөө хадгалах', () => {
    expect(afterError(new GeofencesError('', 403), ready)).toEqual({ state: 'hidden' });
    expect(afterError(new StatesForbiddenError(''), ready)).toEqual({ state: 'hidden' });
    expect(afterError(new TenantBlockedError('suspended'), ready)).toEqual({ state: 'blocked', block: 'suspended' });
    expect(afterError(new Error('x'), ready)).toEqual({ ...ready, failed: true });
    expect(afterError(new Error('x'), { state: 'loading' })).toEqual({ state: 'failed' });
  });
});
