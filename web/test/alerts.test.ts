import { describe, expect, it } from 'vitest';
import {
  appendPage,
  lengthText,
  mergeFirstPage,
  periodStart,
  sensorLimit,
  sensorsText,
  whenText,
} from '@/alerts/alert-list';
import { acknowledgeAlerts, type Alert, AlertDetail, listAlerts } from '@/alerts/alerts-api';
import {
  addPopups,
  AUTO_HIDE_MS,
  catchUpFrom,
  dismiss,
  emptyState,
  hideOld,
  type Incoming,
  parsePopup,
  restore,
} from '@/alerts/popups';

const T = Date.parse('2026-12-22T04:00:00.000Z');
const alert = (id: string, minutesAgo: number): Alert => ({
  id,
  rule_id: 'r',
  route_id: null,
  rule_name: 'Хурд',
  severity: 'warning',
  unit: { id: 'u', name: 'Ачааны 12', plate_number: null, type: 'truck', icon: null, color: null },
  started_at: new Date(T - minutesAgo * 60_000).toISOString(),
  fired_at: new Date(T - minutesAgo * 60_000).toISOString(),
  ended_at: null,
  location: { lat: 47.9, lon: 106.9 },
  max_speed_kmh: 96,
  sensors: [],
  message: null,
  late: false,
  recomputed: false,
  acknowledged_at: null,
  acknowledged_by: null,
  assignee: null,
});
const popup = (id: string, severity: Incoming['severity'] = 'warning', at = T): Incoming => ({
  id,
  rule_name: 'Хурд',
  severity,
  unit_name: 'Ачааны 12',
  fired_at: new Date(at).toISOString(),
  sensors: [],
  message: null,
});
const ids = (list: readonly { id: string }[]): string[] => list.map((x) => x.id);

describe('жагсаалт', () => {
  it('эхний хуудсыг шинэчлэхэд: шинэ нь нэмэгдэж, хүлээн авсан нь арилж, цааш ачаалсан нь үлдэнэ', () => {
    const old = [alert('d', 1), alert('c', 2), alert('b', 3), alert('a', 4)];
    const page = { data: [alert('e', 0), alert('d', 1), alert('b', 3)], next_cursor: 'x' };
    expect(ids(mergeFirstPage(old, page))).toEqual(['e', 'd', 'b', 'a']);
    expect(ids(mergeFirstPage(old, { data: [alert('e', 0)], next_cursor: null }))).toEqual(['e']);
    // Хуудаснаас олон шинэ ирсэн: завсрын мөр алдагдахгүй
    expect(ids(mergeFirstPage([alert('a', 9)], { data: [alert('c', 1), alert('b', 2)], next_cursor: 'x' }))).toEqual([
      'c',
      'b',
    ]);
    // Ижил цагт — id-аар (API-ийн эрэмбэ)
    expect(ids(mergeFirstPage([alert('b', 1), alert('a', 1)], { data: [alert('b', 1)], next_cursor: 'x' }))).toEqual([
      'b',
      'a',
    ]);
  });
  it('дараагийн хуудас давхардахгүй', () => {
    expect(ids(appendPage([alert('b', 1)], { data: [alert('b', 1), alert('a', 2)], next_cursor: null }))).toEqual([
      'b',
      'a',
    ]);
  });
  it('цаг, үргэлжлэх хугацаа', () => {
    const now = new Date(2026, 11, 22, 12, 0);
    const iso = (...a: [number, number, number, number, number]) => new Date(...a).toISOString();
    expect(whenText(iso(2026, 11, 22, 9, 5), now)).toBe('09:05');
    expect(whenText(iso(2026, 11, 21, 23, 59), now)).toBe('Өчигдөр 23:59');
    expect(whenText(iso(2026, 10, 3, 8, 0), now)).toBe('11-03 08:00');
    expect(whenText(iso(2025, 11, 22, 8, 0), now)).toBe('2025-12-22 08:00');
    expect(lengthText(alert('a', 1))).toBe('Үргэлжилж байна');
    expect(lengthText({ started_at: iso(2026, 1, 1, 0, 0), ended_at: iso(2026, 1, 1, 0, 5) })).toBe('5 мин');
    expect(periodStart('all', T)).toBeUndefined();
    expect(periodStart('day', T)).toBe('2026-12-21T04:00:00.000Z');
  });
});

it('мэдрэгчийн утга, хязгаар', () => {
  const volt = { name: 'Тэжээл', kind: 'voltage', unit: 'В', op: 'below', limit: 22, value: 21.4 } as const;
  const door = { ...volt, name: 'Хаалга', kind: 'digital', op: 'above', limit: 0.5, value: 1 } as const;
  expect(sensorsText({ sensors: [volt, door] })).toBe('Тэжээл: 21.4 В, Хаалга: тийм');
  expect(sensorsText({ sensors: [{ ...volt, value: 21.9961 }] })).toBe('Тэжээл: 21.9961 В');
  expect(sensorLimit(volt, true)).toBe('хамгийн бага нь, хязгаар 22 В');
  expect(sensorLimit(volt, false)).toBe('мэдэгдэх үед, хязгаар 22 В');
  expect(sensorLimit(door, true)).toBe('');
  expect(sensorsText({ sensors: [] })).toBe('');
});

describe('цонх', () => {
  it('давхардахгүй; хаасан нь дахин гарахгүй; ноцтой нь дээр', () => {
    let s = addPopups(emptyState('u', T), [popup('a'), popup('a')], T);
    s = addPopups(s, [popup('b', 'critical', T - 5000), popup('c', 'info', T + 5000)], T);
    expect(ids(s.items)).toEqual(['b', 'c', 'a']);
    s = dismiss(s, ['a']);
    expect(addPopups(s, [popup('a')], T)).toBe(s);
  });
  it('энгийн нь өөрөө алга болно, ноцтой нь үлдэнэ', () => {
    const s = addPopups(emptyState('u', T), [popup('a'), popup('b', 'critical')], T);
    expect(hideOld(s, T + AUTO_HIDE_MS - 1)).toBe(s);
    expect(ids(hideOld(s, T + AUTO_HIDE_MS).items)).toEqual(['b']);
  });
  it('сэргээх: зөвхөн ижил хэрэглэгч; эвдэрсэн бол шинээр', () => {
    const s = addPopups(emptyState('u', T), [popup('a')], T);
    expect(restore(JSON.stringify(s), 'u', T + 1)).toEqual(s);
    expect(restore(JSON.stringify(s), 'өөр', T).items).toEqual([]);
    expect(restore('{', 'u', T)).toEqual(emptyState('u', T));
  });
  it('нөхөн асуух хүрээ: нээхээс өмнөхийг үгүй, удаан унтсан бол 10 мин', () => {
    const s = emptyState('u', T);
    expect(Date.parse(catchUpFrom(s, T))).toBe(T);
    expect(Date.parse(catchUpFrom({ ...s, start: 0 }, T + 60_000))).toBe(T - 3 * 60_000);
    expect(Date.parse(catchUpFrom(s, T + 3_600_000))).toBe(T + 3_600_000 - 10 * 60_000);
  });
  it('мессежийн хэлбэр', () => {
    expect(parsePopup({ alert: { ...popup('a'), unit_id: 'u', started_at: 'x' } })).toEqual(popup('a'));
    const old: Partial<Incoming> = popup('a');
    delete old.sensors;
    expect(parsePopup({ alert: old })).toEqual(popup('a'));
    expect(parsePopup({ positions: [] })).toBeNull();
  });
});

describe('API', () => {
  const respond = (body: unknown) => {
    const calls: { url: string; body: unknown }[] = [];
    const f = ((url: string, init: RequestInit) => {
      calls.push({ url, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    }) as typeof fetch;
    return { f, calls };
  };
  it('хоосон шүүлтүүр хүсэлтэд орохгүй', async () => {
    const { f, calls } = respond({ data: [alert('a', 1)], next_cursor: null });
    const page = await listAlerts({ status: 'new', severity: undefined, limit: 50 }, f);
    expect(ids(page.data)).toEqual(['a']);
    expect(calls[0]?.url).toBe('/api/v1/alerts?status=new&limit=50');
  });
  it('хүлээн авах', async () => {
    const { f, calls } = respond({ acknowledged_ids: ['a'] });
    expect(await acknowledgeAlerts(['a', 'b'], f)).toEqual(['a']);
    expect(calls[0]?.body).toEqual({ ids: ['a', 'b'] });
  });
  it('танихгүй нөхцөлтэй хуучин дүрэм дэлгэрэнгүйг унагахгүй', () => {
    const d = { ...alert('a', 1), match: 'all', conditions: [{ type: 'шинэ' }], can_act: true, actions: [] };
    expect(AlertDetail.parse(d).conditions).toEqual([]);
  });
});
