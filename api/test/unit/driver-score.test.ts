import { describe, expect, it } from 'vitest';
import { METRIC } from '../../src/common/measures';
import { MN } from '../../src/i18n/t';
import type { ClickHouseClient } from '../../src/clickhouse/clickhouse-client';
import { DriverScores, HARSH, harshFromSpeed, type HarshEvents, NO_HARSH, score, scoreParts, scoreText } from '../../src/reports/driver-score';
import type { AssignmentRow } from '../../src/reports/driver-tables';
import { readHarsh } from '../../src/reports/harsh-reader';
import { type Points, segment } from '../../src/reports/segments';

const T0 = Date.parse('2026-12-14T00:00:00Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** `[секунд, км/ц]`; байрлалыг хурднаас нь. */
function drive(list: readonly (readonly [number, number])[]): Points {
  let m = 0;
  const lat = list.map(([t, v], i) => {
    const [pt, pv] = list[i - 1] ?? [t, v];
    m += ((v + pv) / 7.2) * (t - pt);
    return 47.9 + m / 111_194.93;
  });
  return {
    length: list.length, t: Float64Array.from(list, ([t]) => T0 + t * 1000), lat: Float64Array.from(lat), lon: new Float64Array(list.length).fill(106.9),
    speed: Float32Array.from(list, ([, v]) => v), ign: new Int8Array(list.length).fill(-1),
  };
}
const steady = (from: number, to: number, step: number, v: number): [number, number][] =>
  Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => [from + i * step, v]);
const events = (list: [number, number][]): HarshEvents => ({ t: Float64Array.from(list, ([t]) => T0 + t * 1000), kind: Uint8Array.from(list, ([, k]) => k) });
const parts = (p: Points, reported = NO_HARSH, marks = [T0, T0 + DAY]) => scoreParts(p, segment(p), marks, 80, reported);
const shift = (id: string, driver: string, a: number, b: number | null): AssignmentRow => ({ driver_id: id, driver, start: T0 + a, end: b === null ? null : T0 + b, source: 'manual' });
const RULE = { minMinutes: 5, speedKmh: 3 };

describe('жолоодлогын үнэлгээ', () => {
  it('хэтэрсэн хугацаагаар; 20 км/ц-аас их хэтрэлт гурав дахин', () => {
    // 1 цаг: 54 мин 70, 3 мин 90, 3 мин 110.
    const p = drive([...steady(0, 3230, 10, 70), ...steady(3240, 3420, 10, 90), ...steady(3430, 3600, 10, 110)]);
    const x = parts(p)[0];
    expect(x).toMatchObject({ drive: HOUR, over: 360_000, max: 110 });
    expect(x?.severe).toBe(180_000 - 10_000 + 10_000 * Number((90 + 110) / 2 > 100));
    // Хэтэрсэн 10% + ноцтой хэсгийн нэмэлт 2 × 4.7%.
    expect(score(x ?? never())).toEqual({ score: 81, speedLoss: 19, harshLoss: null });
  });
  it('хязгаар дээр яг явахад, ганц цэгийн үсрэлтэд хасахгүй', () => {
    expect(score(parts(drive(steady(0, 3600, 10, 80)))[0] ?? never())).toMatchObject({ score: 100, speedLoss: 0 });
    expect(score(parts(drive([...steady(0, 1800, 10, 80), [1810, 140], ...steady(1820, 3600, 10, 80)]))[0] ?? never())).toMatchObject({ score: 100 });
  });
  it('сийрэг цэгээс тоормосыг таахгүй, нягт бол тоолно', () => {
    const sparse = drive([...steady(0, 600, 10, 70), [610, 0], [620, 0], ...steady(630, 1200, 10, 70)]);
    expect(harshFromSpeed(sparse, segment(sparse))).toBeNull();
    // 70 → 0 км/ц 5 секундэд: 3.9 м/с², нэг үйлдэл. Дараа нь 0 → 72 км/ц 5 секундэд. Эцэст аажим.
    const dense = drive([
      ...steady(0, 600, 1, 70), [601, 56], [602, 42], [603, 28], [604, 14], [605, 0], [606, 0], [607, 14.4], [608, 28.8], [609, 43.2], [610, 57.6], [611, 72],
      ...steady(612, 900, 1, 72), [901, 67], [902, 62], [903, 57],
    ]);
    expect([...(harshFromSpeed(dense, segment(dense))?.kind ?? [])]).toEqual([HARSH.brake, HARSH.accel]);
    // GPS-ийн үсрэлт: секундэд 70 км/ц.
    const jump = drive([...steady(0, 300, 1, 70), [301, 0], ...steady(302, 600, 1, 70)]);
    expect(harshFromSpeed(jump, segment(jump))?.t).toHaveLength(0);
  });
  it('төхөөрөмж мэдэгдсэн бол түүнийг; зогсоолын доргилтыг тооцохгүй', () => {
    const p = drive([...steady(0, 3600, 10, 60), ...steady(3610, 7200, 10, 0)]);
    const x = parts(p, events([[100, HARSH.brake], [200, HARSH.accel | HARSH.corner], [5000, HARSH.brake]]))[0] ?? never();
    expect([x.accel, x.brake, x.corner]).toEqual([1, 1, 1]);
    expect(x.measured).toBeCloseTo(x.km, 6);
    // 60 км-т 3 үйлдэл = 100 км-т 5.
    expect(score(x)).toEqual({ score: 75, speedLoss: 0, harshLoss: 25 });
  });
  it('мэдэгдлийг дундуур асаасан бол өмнөх замыг хэмжсэн гэж үзэхгүй', () => {
    // 60 км, 1 цаг зогсоод, дахин 60 км; үйлдэл хоёр дахь аялалд.
    const p = drive([...steady(0, 3600, 10, 60), ...steady(3610, 7200, 10, 0), ...steady(7210, 10_800, 10, 60)]);
    const late = events([[9000, HARSH.brake]]);
    const x = parts(p, late)[0] ?? never();
    expect(x.km).toBeGreaterThan(119);
    expect(Math.abs(x.measured - 60)).toBeLessThan(1);
    expect(score(x).harshLoss).toBe(8);
    // Хоёр хэсэгт хуваахад эхнийх нь хэмжигдээгүй.
    const [a, b] = parts(p, late, [T0, T0 + 1.5 * HOUR, T0 + DAY]);
    expect(a?.measured).toBe(0);
    expect(b?.measured).toBeCloseTo(x.measured, 6);
    expect(score(a ?? never()).harshLoss).toBeNull();
    // Хэмжсэн зам богино: тоо нь харагдана, оноо хасахгүй.
    const s = new DriverScores(80, T0, T0 + DAY);
    const q = drive([...steady(0, 7200, 10, 60), ...steady(7210, 10_800, 10, 0), ...steady(10_810, 12_000, 10, 60)]);
    s.add({ id: '1', name: 'А' }, q, RULE, [], events([[11_500, HARSH.brake]]));
    expect(s.rows(MN)[0]?.slice(8)).toEqual([0, 1, 0, null, 'Жолооч оноогоогүй үед явсан. Огцом үйлдлийг замын зарим хэсэгт л хэмжсэн']);
  });
  it('оноо 0-оос доош орохгүй, бага замд гарахгүй', () => {
    expect(score(parts(drive(steady(0, 3600, 10, 130)))[0] ?? never())).toMatchObject({ score: 0, speedLoss: 300 });
    expect(score(parts(drive(steady(0, 600, 10, 60)))[0] ?? never()).score).toBeNull();
    // 10 минут мэдээлэлтэй, дараа нь 2 цаг холбоогүй: 130 км ч үнэлэх зам нь 20 км.
    const lost = drive([...steady(0, 600, 10, 60), ...steady(7800, 8400, 10, 60)]);
    const x = parts(lost)[0] ?? never();
    expect(x.km).toBeGreaterThan(100);
    expect(score(x).score).toBeNull();
  });
  it('ээлж солигдох мөчөөр хуваана', () => {
    const p = drive(steady(0, 7200, 10, 90));
    const [a, b] = parts(p, events([[1000, HARSH.brake], [6000, HARSH.brake], [6100, HARSH.brake]]), [T0, T0 + 1.5 * HOUR, T0 + DAY]);
    expect([a?.over, b?.over, a?.brake, b?.brake]).toEqual([1.5 * HOUR, 0.5 * HOUR, 1, 2]);
  });

  it('жолоочийн бүх машин нийлнэ, ижил нэртэй хоёр хүн салангид, жолоочгүй нь машинаар', () => {
    const s = new DriverScores(80, T0, T0 + DAY);
    const calm = drive(steady(0, 7200, 10, 60));
    const fast = drive(steady(0, 7200, 10, 90));
    s.add({ id: '1', name: 'А машин' }, calm, RULE, [shift('b1', 'Бат', -HOUR, HOUR), shift('b2', 'Бат', HOUR, null)], events([[60, HARSH.brake]]));
    s.add({ id: '2', name: 'Б машин' }, fast, RULE, [shift('b1', 'Бат', HOUR, 2 * HOUR)], NO_HARSH);
    s.add({ id: '3', name: 'В машин' }, calm, RULE, [], NO_HARSH);
    s.add({ id: '4', name: 'Мэдээлэлгүй' }, drive([]), RULE, [shift('b3', 'Дорж', 0, null)], NO_HARSH);
    const rows = s.rows(MN);
    expect(rows.map((r) => [r[0], r[1], r[2], r[9], r[11], r[12]])).toEqual([
      ['Бат', 'А машин', 100, 0, 0, null],
      ['Бат', 'А машин, Б машин', 42, 1, 8, 'Огцом үйлдлийг замын зарим хэсэгт л хэмжсэн'],
      [null, 'В машин', 100, null, null, 'Жолооч оноогоогүй үед явсан. Огцом үйлдэл хэмжигдээгүй'],
      [null, 'Б машин', 0, null, null, 'Жолооч оноогоогүй үед явсан. Огцом үйлдэл хэмжигдээгүй'],
    ]);
  });
  it('тайлбарт сонгосон хязгаар', () => {
    expect(scoreText(90, METRIC, MN)).toContain('90 км/ц-ээс хэтэрсэн');
    expect(scoreText(90, METRIC, MN)).toContain('110 км/ц');
  });
  it('ClickHouse-ийн мөр', async () => {
    const b = Buffer.alloc(18);
    b.writeBigInt64LE(BigInt(T0), 0);
    b.writeUInt8(HARSH.brake, 8);
    b.writeBigInt64LE(BigInt(T0 + 1), 9);
    b.writeUInt8(HARSH.corner, 17);
    const read = (body: Buffer) => readHarsh({ bytes: () => Promise.resolve(body) } as unknown as ClickHouseClient)('t', 'u', 0, 1, new AbortController().signal);
    expect(await read(b)).toEqual({ t: Float64Array.of(T0, T0 + 1), kind: Uint8Array.of(2, 4) });
    await expect(read(b.subarray(1))).rejects.toThrow('RowBinary');
    await expect(read(Buffer.alloc(9 * 200_001))).rejects.toThrow('too_many_points');
  });
});
function never(): never {
  throw new Error('хоосон');
}
