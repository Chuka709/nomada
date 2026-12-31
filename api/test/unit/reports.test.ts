import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { localUnit, METRIC, speedText } from '../../src/common/measures';
import type { ReportJob } from '../../src/db/reports-db';
import { catalog, MN, translator } from '../../src/i18n/t';
import { Charts } from '../../src/reports/charts';
import { csvHead, csvRow, duration, Sheet, workbook } from '../../src/reports/files';
import { mapUnit, simplify } from '../../src/reports/map-data';
import { fit, PDF_TABLE_ROWS, pdfCell, printable, rangeScale, renderPdf, scale, wrap } from '../../src/reports/pdf';
import { type AssignmentRow, assignmentRows, type ChatRow, chatRows } from '../../src/reports/driver-tables';
import { NO_HARSH } from '../../src/reports/driver-score';
import { decodePoints } from '../../src/reports/point-reader';
import { ReportRejected } from '../../src/reports/rejected';
import { Addresses } from '../../src/reports/addresses';
import { forPrint, runReport, stopText } from '../../src/reports/run-report';
import { daily, type Points, segment, spanMs } from '../../src/reports/segments';
import { engineSpans, gaps, ignitionFault, type ReportZone, speeding, visitFinder } from '../../src/reports/signals';
import { toShape } from '../../src/alerts/zones';
import { batches } from '../../src/reports/sensor-reader';
import { type Bucket, type ReportSensor, SensorCharts, sensorDays, sensorRows } from '../../src/reports/sensor-table';
import type { RouteRow } from '../../src/reports/route-tables';
import { type AlertRow, DEFS, type Extras, type ReportUnit, type Row, tableDefs, TABLES, Totals, unitRows } from '../../src/reports/tables';
import { dayCount, dayStarts, Zone } from '../../src/reports/zone';

type Sample = [number, number, number | null, boolean | null];
const file = JSON.parse(readFileSync(join(__dirname, '../../../schemas/report-segments/cases.json'), 'utf8')) as {
  lat0: number;
  lon: number;
  cases: { name: string; rule?: [number, number]; points: Sample[]; stops: [number, number][]; trip_km: number }[];
};
const M_PER_DEG = 111_194.93;
const T0 = Date.parse('2026-12-14T00:00:00Z');
const points = (list: Sample[], t0 = T0): Points => ({
  length: list.length,
  t: Float64Array.from(list, (x) => t0 + x[0] * 1000),
  lat: Float64Array.from(list, (x) => file.lat0 + x[1] / M_PER_DEG),
  lon: Float64Array.from(list, () => file.lon),
  speed: Float32Array.from(list, (x) => x[2] ?? Number.NaN),
  ign: Int8Array.from(list, (x) => (x[3] === null ? -1 : x[3] ? 1 : 0)),
});

describe('segment: schemas/report-segments/cases.json', () => {
  it.each(file.cases)('$name', ({ points: list, rule: [minMinutes, speedKmh] = [5, 3], stops, trip_km }) => {
    const p = points(list);
    const s = segment(p, { minMinutes, speedKmh });
    expect(s.stops.map((r) => [r.i0, r.i1].map((i) => ((p.t[i] ?? 0) - T0) / 1000))).toEqual(stops);
    expect(s.trips.reduce((a, t) => a + t.km, 0)).toBeCloseTo(trip_km, 2);
  });

  it('холбоогүй явсан зай гүйлтэд орж, тусдаа харагдана', () => {
    const p = points([[0, 0, 80, null], [60, 1300, 83, null], [3480, 86300, 81, null], [3540, 87600, 80, null]]);
    const [trip] = segment(p).trips;
    expect(trip?.silentKm).toBeCloseTo(85, 1);
    expect(trip?.cut).toBe('both');
    expect(trip && spanMs(p, trip)).toBe(3_540_000);
  });
  it('аялалд үлдсэн зогсоолын мэдээлэлгүй завсар «холбоогүй явсан» биш', () => {
    const p = points([[0, 0, 40, null], [60, 600, 0, null], [660, 620, 0, null], [720, 1200, 40, null], [1320, 11200, 60, null]]);
    const s = segment(p, { minMinutes: 15, speedKmh: 3 });
    expect(s.stops).toEqual([]);
    expect(s.trips.map((t) => [t.silentMs, Math.round(t.silentKm), t.shortStops])).toEqual([[600_000, 10, 1]]);
    const [day] = daily(p, s, [T0, T0 + 86_400_000]);
    expect(day).toMatchObject({ silentMs: 600_000, driveMs: 720_000, stopMs: 0, trips: 1 });
  });
  it('хоосон, ганц цэг', () => {
    expect(segment(points([]))).toEqual({ stops: [], shortStops: [], trips: [], quietKmh: 3 });
    expect(segment(points([[0, 0, 50, null]])).trips).toEqual([]);
  });
});

describe('Zone', () => {
  it('өдрийн зааг байгууллагын цагаар', () => {
    const z = new Zone('Asia/Ulaanbaatar');
    expect(dayStarts(z, '2026-12-14', '2026-12-15').map((t) => new Date(t).toISOString())).toEqual([
      '2026-12-13T16:00:00.000Z', '2026-12-14T16:00:00.000Z', '2026-12-15T16:00:00.000Z',
    ]);
    expect(z.text(Date.parse('2026-12-14T16:00:05Z'))).toBe('2026-12-15 00:00:05');
    expect(dayCount('2026-02-28', '2026-03-01')).toBe(2);
  });
  it('цаг шилждэг бүсэд өдөр 23, 25 цагтай', () => {
    const d = dayStarts(new Zone('Europe/Berlin'), '2026-03-28', '2026-03-30');
    expect(d.slice(1).map((t, i) => (t - (d[i] ?? 0)) / 3_600_000)).toEqual([24, 23, 24]);
  });
});

const zone = new Zone('Asia/Ulaanbaatar');
const extras = (x: Partial<Extras> = {}): Extras => ({
  speedLimit: 80, visits: () => [], bad: new Float64Array(), alerts: [], routes: [], sensors: [], assignments: [], chat: [], until: Date.parse('2026-12-23T00:00:00Z'), t: MN, ...x,
});
const unit: ReportUnit = { id: 'u', name: 'Машин', plate: '1234УБА', ignition: true, stop_min: 5, stop_speed: 3 };
const cell = (table: keyof typeof DEFS, row: Row | undefined, key: string) => row?.[DEFS[table].columns.findIndex((c) => c.key === key)];

describe('хүснэгт', () => {
  // Орон нутгийн 23:50-д эхэлж, шөнө дундыг давсан аялал.
  const p = points(
    [[0, 0, 0, null], [400, 0, 0, null], [1000, 6000, 60, null], [1300, 9000, 60, null], [1360, 9600, 0, null], [2000, 9600, 0, null]],
    Date.parse('2026-12-14T15:45:00Z'),
  );
  const days = dayStarts(zone, '2026-12-14', '2026-12-15');
  const rows = unitRows(unit, p, zone, days, new Set(TABLES), extras());

  it('бүх мөр баганатайгаа тохирно', () => {
    for (const k of TABLES) for (const r of rows[k] ?? []) expect(r).toHaveLength(DEFS[k].columns.length);
  });
  it('өдрийн нийлбэр нь хураангуйтай тэнцүү', () => {
    expect(rows.daily?.map((r) => cell('daily', r, 'date'))).toEqual(['2026-12-14', '2026-12-15']);
    for (const key of ['km', 'drive', 'stop']) {
      const sum = (rows.daily ?? []).reduce((a, r) => a + Number(cell('daily', r, key)), 0);
      expect(sum).toBeCloseTo(Number(cell('summary', rows.summary?.[0], key)), 1);
    }
    expect(cell('summary', rows.summary?.[0], 'km')).toBeCloseTo(9.6, 1);
  });
  it('7 хоног холбоогүй хөдөлсөн: явсан хугацаа, дундаж хурдад орохгүй; GPS-ийн үсрэлт дээд хурд биш', () => {
    const wk = 7 * 86_400;
    const q = points([[0, 0, 40, null], [60, 600, 294, null], [120, 1200, 40, null], [wk, 600_000, 40, null], [wk + 60, 600_600, 40, null]], days[0]);
    const r = unitRows(unit, q, zone, dayStarts(zone, '2026-12-14', '2026-12-22'), new Set(TABLES), extras());
    const [s, t] = [r.summary?.[0], r.trips?.[0]];
    expect(['km', 'silent_km', 'drive', 'silent', 'avg', 'max'].map((k) => cell('summary', s, k))).toEqual([600.6, 598.8, 180_000, (wk - 120) * 1000, 36, 40]);
    expect(['duration', 'silent', 'avg', 'max'].map((k) => cell('trips', t, k))).toEqual([(wk + 60) * 1000, (wk - 120) * 1000, 36, 40]);
  });
  it('мэдээлэлгүй машин хураангуйд хоосон мөртэй, бусдад мөргүй', () => {
    const none = unitRows(unit, points([]), zone, days, new Set(TABLES), extras());
    expect(none.summary).toHaveLength(1);
    expect(cell('summary', none.summary?.[0], 'km')).toBeNull();
    expect([none.daily, none.trips, none.stops]).toEqual([[], [], []]);
  });
  it('нийт дүн: зай нэмэгдэж, дээд хурд хамгийн их, дундаж нь зай/хугацаа', () => {
    const t = new Totals(DEFS.daily);
    expect(t.row()).toBeNull();
    t.add(['А', null, '2026-12-14', 12, 2, 3_600_000, 60_000, 0, 10, 90, 2, 1]);
    t.add(['Б', null, '2026-12-14', 50, 0, 3_600_000, 0, 60_000, 50, 70, 1, 2]);
    expect(t.row()).toEqual(['Нийт', null, null, 62, 2, 7_200_000, 60_000, 60_000, 30, 90, 3, 3]);
  });
});

describe('хурд хэтрэлт', () => {
  it('≥ 2 дараалсан цэг; яг хязгаар, GPS-ийн үсрэлт, тасарсан мэдээлэл', () => {
    const p = points([
      [0, 0, 80, null], [30, 700, 90, null], [60, 1400, 80, null], // ганц цэг
      [90, 2100, 85, null], [120, 2800, 300, null], [150, 3500, 95, null], [180, 4200, 80.00003, null],
      [210, 4900, 88, null], [810, 18_000, 89, null], [840, 18_700, 87, null], // 10 минут тасарсан: өмнөх ганц цэг орохгүй
    ]);
    expect(speeding(p, 80)).toEqual([{ i0: 3, i1: 5, max: 95 }, { i0: 8, i1: 9, max: 89 }]);
    const r = unitRows(unit, p, zone, dayStarts(zone, '2026-12-14', '2026-12-14'), new Set(TABLES), extras()).speeding?.[0];
    expect(['duration', 'limit', 'max', 'avg', 'km'].map((k) => cell('speeding', r, k))).toEqual([60_000, 80, 95, 84, 1.4]);
  });
});

describe('геозонд очсон', () => {
  const circle = (name: string, m: number, radius_m: number): ReportZone => ({
    ...toShape({ kind: 'circle', geometry: { type: 'Point', coordinates: [file.lon, file.lat0 + m / M_PER_DEG] }, radius_m, width_m: null }), name,
  });
  it('орох, 50 м хүртэл хэлбэлзэхэд гарахгүй, гарах, давхцсан геозон', () => {
    const find = visitFinder([circle('Агуулах', 1000, 200), circle('Хот', 0, 5000)]);
    const p = points([[0, 0, 40, null], [60, 700, 40, null], [90, 900, 5, null], [150, 1230, 5, null], [200, 1100, 5, null], [260, 1300, 40, null], [600, 9000, 90, null]]);
    expect(find(p)).toEqual([
      { zone: 'Хот', i0: 0, i1: 5, fromStart: true, toEnd: false }, // 340 секунд холбоогүй: дотор байсан сүүлийн цэг
      { zone: 'Агуулах', i0: 2, i1: 5, fromStart: false, toEnd: false },
    ]);
  });
  it('төгсгөлд дотор хэвээр; геозонгүй', () => {
    const p = points([[0, 0, 40, null], [30, 1000, 0, null], [60, 1000, 0, null]]);
    expect(visitFinder([circle('А', 1000, 100)])(p)).toEqual([{ zone: 'А', i0: 1, i1: 2, fromStart: false, toEnd: true }]);
    expect(visitFinder([])(p)).toEqual([]);
  });
});

describe('мото цаг', () => {
  it('хөдөлгөөн, сул зогсолт; утгагүй бичлэг 5 мин хүртэл; тасарсан үе орохгүй', () => {
    const p = points([
      [0, 0, 0, true], [60, 0, 0, null], [120, 0, 0, null], [150, 300, 40, true], [210, 900, 40, null], [240, 1200, 0, false],
      [300, 1200, 0, true], [1200, 1200, 0, true], [1260, 1200, 0, false],
    ]);
    const spans = engineSpans(p, segment(p)).map((x) => [(x.from - T0) / 1000, (x.to - T0) / 1000, x.idle]);
    expect(spans).toEqual([[0, 120, true], [120, 240, false], [1200, 1260, true]]);
  });
  it('шөнө дундыг давсан асаалт хоёр өдөрт хуваагдаж, нэг удаа асаасан', () => {
    const start = Date.parse('2026-12-14T15:58:00Z');
    const p = points([[0, 0, 40, true], [60, 600, 40, true], [180, 1800, 40, true], [240, 2400, 40, false]], start);
    const r = unitRows(unit, p, zone, dayStarts(zone, '2026-12-14', '2026-12-15'), new Set(TABLES), extras()).engine_hours;
    expect(r?.map((x) => ['date', 'engine', 'starts'].map((k) => cell('engine_hours', x, k)))).toEqual([['2026-12-14', 120_000, 1], ['2026-12-15', 120_000, 0]]);
  });
  it('мэдрэгч ашиглагдахгүй бол 0 биш, шалтгаан', () => {
    const driven = points(Array.from({ length: 6 }, (_, i): Sample => [i * 30, i * 400, 50, false]));
    const none = points([[0, 0, 40, null], [30, 300, 40, null]]);
    expect([ignitionFault(driven, true), ignitionFault(none, true), ignitionFault(driven, false)]).toEqual(['unwired', 'silent', 'off']);
    expect(ignitionFault(points([[0, 0, 0, false], [600, 0, 0, false]]), true)).toBeNull();
    const [r] = unitRows(unit, driven, zone, dayStarts(zone, '2026-12-14', '2026-12-14'), new Set(TABLES), extras()).engine_hours ?? [];
    expect(cell('engine_hours', r, 'engine')).toBeNull();
    expect(cell('engine_hours', r, 'note')).toContain('холбогдоогүй');
  });
});

describe('холболтын асуудал', () => {
  const H = 3600;
  it('явж байхад 5 мин, зогсоход 2 цаг; ирмэг; GPS-гүй бичлэг', () => {
    const p = points([[H, 0, 40, null], [H + 200, 2000, 40, null], [H + 600, 9000, 40, null], [H + 630, 9000, 0, null], [2.5 * H, 9000, 0, null], [5 * H, 9000, 0, null]]);
    const bad = Float64Array.from([T0 + 3 * H * 1000, T0 + 4 * H * 1000]);
    const list = gaps(p, bad, T0, T0 + 8 * H * 1000).map((g) => [(g.from - T0) / 1000, (g.to - T0) / 1000, g.moving, g.noFix]);
    expect(list).toEqual([[H + 200, H + 600, true, 0], [2.5 * H, 5 * H, false, 2], [5 * H, 8 * H, false, 0]]);
  });
  it('шалтгаан: GPS эсвэл холбоо', () => {
    const p = points([[0, 0, 0, null], [10 * H, 0, 0, null]]);
    const note = (n: number): unknown => {
      const bad = Float64Array.from({ length: n }, (_, i) => T0 + (i + 1) * 60_000);
      const x = extras({ bad, until: T0 + 10 * H * 1000 });
      return cell('connection', unitRows(unit, p, zone, [T0, T0 + 86_400_000], new Set(TABLES), x).connection?.[0], 'note');
    };
    expect([0, 1, 10].map(note)).toEqual(['Мэдээлэл ирээгүй', 'Мэдээлэл бараг ирээгүй (GPS-гүй 1 бичлэг)', 'GPS байршил тогтоогоогүй (10 бичлэг)']);
  });
  it('мэдээлэл огт ирээгүй; тайлангийн хугацаа ирээдүйд', () => {
    const empty = points([]);
    expect(gaps(empty, new Float64Array(), T0, T0 + 86_400_000)).toHaveLength(1);
    expect(gaps(empty, new Float64Array(), T0, T0 - 1)).toEqual([]);
    const r = unitRows(unit, empty, zone, dayStarts(zone, '2026-12-14', '2026-12-14'), new Set(TABLES), extras()).connection?.[0];
    expect(['start', 'end'].map((k) => cell('connection', r, k))).toEqual([null, null]);
    expect(cell('connection', r, 'note')).toBe('Энэ хугацаанд байршил ирээгүй. Мэдээлэл ирээгүй');
  });
});

describe('үйл явдал, сүүлийн мэдээлэл', () => {
  const p = points([[0, 0, 40, null], [30, 300, 0, null], [630, 300, 0, null]]);
  const day = dayStarts(zone, '2026-12-14', '2026-12-14');
  it('дууссан ба үргэлжилж буй', () => {
    const a: AlertRow = { rule: 'Хурд', severity: 'critical', start: T0, end: T0 + 60_000, maxSpeed: 91.26, lat: 47.9, lon: 106.9, acknowledgedAt: null, acknowledgedBy: null };
    const rows = unitRows(unit, p, zone, day, new Set(TABLES), extras({ alerts: [a, { ...a, severity: 'info', end: null }] })).events;
    expect(rows?.map((r) => ['severity', 'duration', 'max'].map((k) => cell('events', r, k)))).toEqual([['Ноцтой', 60_000, 91.3], ['Мэдээлэл', null, 91.3]]);
    const t = new Totals(DEFS.events);
    t.add(rows?.[0] ?? []);
    expect(t.row()).toBeNull();
  });
  it('зогссон цаг, хэр удсан, GPS алдагдсан', () => {
    const r = unitRows(unit, p, zone, day, new Set(TABLES), extras({ until: T0 + 3_630_000, bad: Float64Array.of(T0 + 700_000) })).last_data?.[0];
    expect(['last', 'age', 'state', 'since', 'ignition'].map((k) => cell('last_data', r, k))).toEqual([T0 + 630_000, 3_000_000, 'Зогссон', T0 + 30_000, null]);
    expect(cell('last_data', r, 'note')).toContain('GPS');
  });
});

/** ZIP-ийг задалж CRC-г шалгана. */
function unzip(b: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  const end = b.length - 22;
  expect(b.readUInt32LE(end)).toBe(0x06054b50);
  let at = b.readUInt32LE(end + 16);
  for (let i = 0; i < b.readUInt16LE(end + 10); i++) {
    expect(b.readUInt32LE(at)).toBe(0x02014b50);
    const [crc, packed, size, nameLen, local] = [b.readUInt32LE(at + 16), b.readUInt32LE(at + 20), b.readUInt32LE(at + 24), b.readUInt16LE(at + 28), b.readUInt32LE(at + 42)];
    const name = b.toString('utf8', at + 46, at + 46 + nameLen);
    expect(b.readUInt32LE(local)).toBe(0x04034b50);
    const from = local + 30 + b.readUInt16LE(local + 26);
    const raw = inflateRawSync(b.subarray(from, from + packed));
    expect([raw.length, crc32(raw)]).toEqual([size, crc]);
    out.set(name, raw.toString('utf8'));
    at += 46 + nameLen;
  }
  return out;
}

describe('маршрутын биелэлт', () => {
  // 3 км, цэг хооронд 1 км; 600 секунд тутам нэг цэг.
  const p = points([[0, 0, 0, null], [600, 0, 0, null], [1200, 1000, 30, null], [1800, 2000, 30, null], [2400, 3000, 0, null], [3000, 3000, 0, null]]);
  const s = (n: number, arrived: number | null, more: Partial<RouteRow['stops'][number]> = {}): RouteRow['stops'][number] => ({
    name: null, address: `Цэг ${String(n)}`, service_s: 600, leg_m: 900, plan_arrive: T0 + n * 600_000, arrived: arrived === null ? null : T0 + arrived * 1000,
    departed: null, manual: false, to: null, orders: 1, open: 0, drops: 1, delivered: 1, failed: 0, proofs: 0, ...more,
  });
  const route = (stops: RouteRow['stops'], more: Partial<RouteRow> = {}): RouteRow => ({
    date: '2026-12-14', start_at: T0, has_start: true, started_at: T0 + 600_000, planned: true, stops, ...more,
  });
  const days = dayStarts(zone, '2026-12-14', '2026-12-14');
  const run = (r: RouteRow) => unitRows(unit, p, zone, days, new Set(['routes', 'route_stops']), extras({ routes: [r] }));
  const get = (r: RouteRow, key: string) => cell('routes', run(r).routes?.[0], key);

  it('дууссан маршрут: зөрүү, цагтаа/хоцорсон, ижил хэсгийн зай', () => {
    const r = route([
      s(1, 1200, { to: T0 + 1_200_000, proofs: 1, departed: T0 + 1_500_000 }),
      s(2, 1800, { to: T0 + 1_799_000, manual: true }),
      s(3, 2400, { delivered: 0, failed: 1, name: 'Дэлгүүр' }),
    ]);
    expect(['start', 'end', 'diff', 'plan_km', 'km', 'stops', 'visited', 'on_time', 'late', 'delivered', 'failed', 'proofs', 'note'].map((k) => get(r, k)))
      .toEqual([T0 + 600_000, T0 + 2_400_000, 10, 2.7, 3, 3, 3, 1, 1, 2, 1, 1, null]);
    const [a, b, last] = run(r).route_stops ?? [];
    expect(['stop', 'diff', 'late', 'plan_service', 'service', 'source', 'result'].map((k) => cell('route_stops', a, k)))
      .toEqual(['Цэг 1', 10, null, 600_000, 300_000, 'GPS', 'Хүргэсэн 1']);
    // 1 секунд хоцорсон ч 0 мин гэж харагдахгүй.
    expect([cell('route_stops', b, 'late'), cell('route_stops', b, 'source')]).toEqual([1, 'Гараар']);
    expect([cell('route_stops', last, 'stop'), cell('route_stops', last, 'result')]).toEqual(['Дэлгүүр', 'Амжилтгүй 1']);
  });
  it('гарсан нь бүртгэгдээгүй бол хоёр зай хоёулаа эхний цэгээс; эрт ирсэн нь хасах', () => {
    const r = route([s(3, 1200), s(4, 1800)], { started_at: null });
    expect(['plan_km', 'km', 'diff'].map((k) => get(r, k))).toEqual([0.9, 1, -10]);
  });
  it('очоогүй цэг, төлөвлөгөөгүй, хугацаанаас гарсан бол зай, зөрүү хоосон', () => {
    for (const r of [
      route([s(1, 1200), s(2, null, { delivered: 0, open: 1 })]),
      route([s(1, 1200), s(2, 1800)], { planned: false }),
    ]) expect(['plan_km', 'km', 'diff'].map((k) => get(r, k))).toEqual([null, null, null]);
    expect(get(route([s(1, 1200), s(2, 30 * 3600)]), 'km')).toBeNull();
    expect(get(route([s(1, null, { delivered: 0, open: 1 })], { planned: false }), 'note')).toBe('Төлөвлөсөн цаг тооцоологдоогүй. Дуусаагүй захиалга 1');
  });
  it('дараалал зөрсөн, ачсан цэг, маршрутгүй машин', () => {
    const rows = run(route([s(1, 1800, { drops: 0, delivered: 0 }), s(2, 1200), s(3, 2400), s(4, null)])).route_stops ?? [];
    expect(rows.map((r) => cell('route_stops', r, 'note'))).toEqual([null, 'Дараалал зөрсөн', null, 'Очсон нь бүртгэгдээгүй']);
    expect(cell('route_stops', rows[0], 'result')).toBe('Ачих цэгт очсон');
    // Очоогүй ачих цэг (захиалга нь амжилтгүй болсон) «очсон» гэж гарахгүй.
    const missed = run(route([s(1, null, { drops: 0, delivered: 0 }), s(2, 1200)])).route_stops ?? [];
    expect(cell('route_stops', missed[0], 'result')).toBeNull();
    expect(unitRows(unit, p, zone, days, new Set(['routes']), extras()).routes).toEqual([]);
  });
});

describe('файл', () => {
  it('CSV: BOM, хашилт, томьёоны хамгаалалт', () => {
    const cols = DEFS.stops.columns;
    expect(csvHead(cols).startsWith('\uFEFFМашин,Улсын дугаар,')).toBe(true);
    const t = Date.parse('2026-12-14T00:00:00Z');
    expect(csvRow(['=1+1', 'а"б,в', t, t + 90_000, 90_000, null, '47.90000, 106.90000', null], cols, zone)).toBe(
      `'=1+1,"а""б,в",2026-12-14 08:00:00,2026-12-14 08:01:30,0:01:30,,"47.90000, 106.90000",\r\n`,
    );
    expect(duration(100 * 3_600_000 + 61_000)).toBe('100:01:01');
  });
  it('XLSX: зөв ZIP, огноо тоогоор, тусгай тэмдэгт', () => {
    const cols = DEFS.stops.columns;
    const s = new Sheet('Зогсолт', 2, cols, zone);
    const t = Date.parse('2026-12-14T00:00:00Z');
    s.write([['<А&Б>\u0001', null, t, t, 43_200_000, 'x', 1.5]]);
    s.write([['=1+1', null, t, t, 0, 'x', null]]);
    const files = unzip(workbook([['Хугацаа', 'x']], [{ name: 'Зогсолт', entry: s.end(['Нийт', null, null, null, 43_200_000, null, null]) }], 'Тухай'));
    const xml = files.get('xl/worksheets/sheet2.xml') ?? '';
    expect(xml).toContain('&lt;А&amp;Б&gt;</t>');
    expect(Number(/<c s="2"><v>([\d.]+)/.exec(xml)?.[1])).toBeCloseTo(46_370 + 8 / 24, 8);
    expect(xml).toContain('<v>0.5</v>');
    expect(xml.match(/<row/g)).toHaveLength(4);
    expect(files.get('xl/workbook.xml')).toContain('name="Зогсолт" sheetId="2"');
  });
});

describe('график', () => {
  const row = (table: 'daily' | 'summary' | 'speeding', x: Record<string, string | number>): Row => DEFS[table].columns.map((c) => x[c.key] ?? null);
  it('өдрийн хоосон зай 0, холбоогүй гүйлт тусдаа, ижил нэртэй машин нийлэхгүй', () => {
    const c = new Charts(new Set(['daily', 'summary']), ['2026-12-14', '2026-12-15', '2026-12-16']);
    c.add('daily', '1', [row('daily', { unit: 'A', date: '2026-12-14', km: 10, silent_km: 4 })]);
    c.add('daily', '2', [row('daily', { unit: 'A', date: '2026-12-14', km: 1 }), row('daily', { unit: 'A', date: '2026-12-16', km: 2 })]);
    c.add('summary', '1', [row('summary', { unit: 'A', km: 10, silent_km: 4 })]);
    c.add('summary', '2', [row('summary', { unit: 'A', km: 30 })]);
    const [day, unit] = c.result();
    expect(day).toMatchObject({ key: 'km_day', labels: ['2026-12-14', '2026-12-15', '2026-12-16'], values: [[7, 0, 2], [4, 0, 0]], more: 0 });
    expect(unit).toMatchObject({ key: 'km_unit', labels: ['A', 'A'], values: [[30, 6], [0, 4]] });
  });
  it('эхний 20 машин, үлдсэнийг тоогоор; ганц машин, ганц өдөрт график алга', () => {
    const c = new Charts(new Set(['speeding', 'daily']), ['2026-12-14']);
    for (let i = 0; i < 25; i++) c.add('speeding', String(i), Array.from({ length: i + 1 }, () => row('speeding', { unit: `M${String(i)}` })));
    const [only, ...rest] = c.result();
    expect(rest).toEqual([]);
    expect([only?.labels.length, only?.labels[0], only?.values[0]?.[0], only?.more]).toEqual([20, 'M24', 25, 5]);
    const one = new Charts(new Set(['summary']), ['2026-12-14']);
    one.add('summary', '1', [row('summary', { unit: 'A', km: 5 })]);
    expect(one.result()).toEqual([]);
  });
});

describe('газрын зургийн тойм', () => {
  const unit: ReportUnit = { id: 'u', name: 'A', plate: null, ignition: true, stop_min: 5, stop_speed: 3 };
  it('шулуун замын дундах цэгийг хасаж, эргэлтийг үлдээнэ', () => {
    const p = points([[0, 0, 40, null], [10, 100, 40, null], [20, 200, 40, null], [30, 300, 40, null]]);
    p.lon[3] = file.lon + 0.01;
    expect(simplify(p, [0, 1, 2, 3], 15)).toEqual([0, 2, 3]);
    expect(simplify(p, [0], 15)).toEqual([]);
  });
  it('холбоогүй хэсэг тусдаа; зогсолт хугацаатай', () => {
    const m = mapUnit(unit, points([[0, 0, 0, null], [600, 0, 0, null], [660, 1000, 60, null], [720, 2000, 60, null], [4320, 60000, 60, null], [4380, 61000, 60, null]]), 1);
    expect(m?.lines).toHaveLength(2);
    expect(m?.gaps).toHaveLength(1);
    expect(m?.stops.map((s) => s.slice(2))).toEqual([[T0, T0 + 600_000]]);
    expect(mapUnit(unit, points([]), 1)).toBeNull();
  });
  it('олон машинтай тайланд цэгийн тоо төсвөөс хэтрэхгүй', () => {
    // Зигзаг: хялбаршуулахад амаргүй.
    const p = points(Array.from({ length: 20_000 }, (_, i): Sample => [i * 10, i * 100, 40, null]));
    p.lon.forEach((_, i) => { p.lon[i] = file.lon + (i % 2) * 0.002 + (i % 7) * 0.0005; });
    expect(mapUnit(unit, p, 500)?.lines.flat().length).toBeLessThanOrEqual(120);
    expect(mapUnit(unit, p, 1)?.lines.flat().length).toBeLessThanOrEqual(4_000);
    // Олон богино аялал, олон тасалдал: хэсгийн тоо ч мөн хязгаартай.
    const many = points(Array.from({ length: 3_000 }, (_, i): Sample => [Math.floor(i / 3) * 1200 + (i % 3) * 400, i * 1500, 40, null]));
    const m = mapUnit(unit, many, 500);
    expect((m?.lines.flat().length ?? 0) + (m?.gaps.length ?? 0)).toBeLessThanOrEqual(150);
  });
});

describe('PDF', () => {
  const zone = new Zone('Asia/Ulaanbaatar');
  const col = (type: 'km' | 'duration' | 'time' | 'text' | 'int') => ({ key: 'k', label: 'K', type });
  it('утга, фонтод байхгүй тэмдэгт', () => {
    expect(pdfCell(12345.678, col('km'), zone)).toBe('12\u00a0345.68');
    expect(pdfCell(-5, col('int'), zone)).toBe('–5');
    expect(pdfCell(null, col('km'), zone)).toBe('–');
    expect(pdfCell(T0, col('time'), zone)).toBe('2026-12-14 08:00:00');
    expect(printable('Өвөрхангай ҮЙЛЧИЛГЭЭ ≥ 5 车😀')).toBe('Өвөрхангай ҮЙЛЧИЛГЭЭ >= 5 ??');
  });
  it('урт толгой үг хаяхгүй; орчуулгад фонтод байхгүй тэмдэгт алга', () => {
    const doc = { widthOfString: (x: string) => x.length } as unknown as Parameters<typeof wrap>[0];
    expect(wrap(doc, 'Время в пути без связи', 7)).toEqual(['Время в', 'пути', 'без', 'связи']);
    for (const l of ['en', 'ru'] as const)
      // Монгол нь ч фонтод багтахгүй («₮», «→») бол зөвхөн захидал, мессежийнх.
      for (const v of Object.entries(catalog(l)).flatMap(([k, x]) => printable(k) !== k ? [] : (typeof x === 'string' ? [x] : Object.values(x)))) expect(printable(v)).toBe(v);
  });
  it('тэнхлэг, баганын өргөн', () => {
    expect(scale(2700, false)).toEqual({ step: 1000, top: 3000 });
    expect(scale(3, true)).toEqual({ step: 1, top: 3 });
    expect(scale(0, false).top).toBeGreaterThan(0);
    expect(fit([100, 50], [true, false], 200)).toEqual([100, 50]);
    expect(fit([300, 100], [true, false], 300)).toEqual([200, 100]);
    expect(fit([300, 300], [false, false], 300)).toEqual([150, 150]);
  });
  it('урт хүснэгт таслагдаж, график, хоосон хүснэгттэй хамт зурагдана', async () => {
    const columns = [{ ...col('text'), label: 'Машин' }, { ...col('km'), label: 'Гүйлт, км' }];
    const rows = Array.from({ length: PDF_TABLE_ROWS + 5 }, (_, i): Row => [`М${String(i)}`, i]);
    const input = (n: number) => ({
      title: 'Тайлан', subtitle: 'A', about: [['Байгууллага', 'A']] as [string, string][],
      charts: [{ key: 'k', title: 'Гүйлт', unit: 'км', kind: 'day' as const, series: ['a', 'b'], labels: ['2026-12-14', '2026-12-15'], values: [[1, 2], [0, 1]], more: 0 }],
      sensorCharts: [{ unit: 'М1', sensor: 'Тэжээл', measure: 'В', labels: ['2026-12-14', '2026-12-15'], min: [27, null], max: [28.5, null], avg: [28, null] }],
      tables: [{ title: 'Аялал', columns, rows: rows.slice(0, n), total: ['Нийт', 5] as Row, count: n }, { title: 'Хоосон', columns, rows: [], total: null, count: 0 }],
    });
    const pages = async (n: number): Promise<number> => {
      const b = await renderPdf(input(n), zone, new AbortController().signal);
      expect(b.subarray(0, 5).toString('latin1')).toBe('%PDF-');
      return Number(/\/Count (\d+)/.exec(b.toString('latin1'))?.[1]);
    };
    // Тухай, дараа нь график ба хоёр богино хүснэгт нэг хуудсанд.
    expect(await pages(3)).toBe(2);
    expect(await pages(PDF_TABLE_ROWS + 5)).toBe(await pages(PDF_TABLE_ROWS));
    await expect(renderPdf(input(3), zone, AbortSignal.abort())).rejects.toThrow();
  });
});

const raw = { valid_from: null, valid_min: null, valid_max: null, table: [] };
const volts: ReportSensor = {
  name: 'Тэжээл', kind: 'voltage', unit: 'В', sources: [{ param: 'power', factor: 1 }], only_ignition_on: false, calibrations: [raw],
};
/** ClickHouse-ийн бүлэглэлт (sensor-reader.ts): өдөр, үе, хүснэгтийн хэсэг, хасагдсан эсэх. Утга: [өдөр, цаг, x, үе, ok]. */
const group = (list: [number, number, number, number?, boolean?][], s: ReportSensor = volts, sensor = 0): Bucket[] => {
  const out = new Map<string, Bucket>();
  for (const [day, at, x, per = 0, ok = true] of list) {
    const seg = (s.calibrations[per]?.table ?? []).filter((p) => p.x <= x).length;
    const key = [day, per, seg, ok].join();
    const b = out.get(key);
    if (b) out.set(key, { ...b, n: b.n + 1, total: b.total + x, min: Math.min(b.min, x), max: Math.max(b.max, x), last: x, lastAt: at });
    else out.set(key, { sensor, day, per, ok, n: 1, total: x, min: x, max: x, first: x, firstAt: at, last: x, lastAt: at });
  }
  return [...out.values()];
};
describe('мэдрэгч', () => {
  const cases = (JSON.parse(readFileSync(join(__dirname, '../../../schemas/sensors/cases.json'), 'utf8')) as {
    cases: { name: string; table: [number, number][]; values: [number, number][] }[];
  }).cases;
  const date = (d: number) => `2026-12-${String(14 + d)}`;
  const rowsOf = (list: [ReportSensor, Bucket[]][]) =>
    sensorRows(['М', null], sensorDays(list.map(([s]) => s), list.flatMap(([, b], i) => b.map((x) => ({ ...x, sensor: i })))), date).map((r) => r.slice(2));

  it.each(cases)('cases.json: $name — бүлгээр тооцсон нь бичлэг бүрийг тохируулсантай тэнцүү', ({ table, values }) => {
    const s = { ...volts, calibrations: [{ ...raw, table: table.map(([x, y]) => ({ x, y })) }] };
    const [day] = sensorDays([s], group(values.map(([x], i) => [0, i, x]), s))[0]?.days ?? [];
    const ys = values.map(([, y]) => y);
    expect(day?.n).toBe(values.length);
    expect(day?.value?.avg).toBeCloseTo(ys.reduce((a, b) => a + b, 0) / ys.length, 6);
    expect([day?.value?.first, day?.value?.last]).toEqual([ys[0], ys.at(-1)]);
    expect([day?.value?.min, day?.value?.max]).toEqual([Math.min(...ys), Math.max(...ys)]);
  });
  it('үе бүр өөрийн хүснэгтээр; хасагдсан утга тоонд л орно', () => {
    const tank = { ...volts, name: 'Түлш', kind: 'fuel_level' as const, unit: 'л', calibrations: [
      { ...raw, table: [{ x: 0, y: 0 }, { x: 10, y: 100 }] }, { ...raw, valid_from: '2026-12-14T06:00:00Z', table: [{ x: 0, y: 0 }, { x: 10, y: 400 }] },
    ] };
    expect(rowsOf([[tank, group([[0, 1, 5], [0, 2, 99, 0, false], [0, 3, 5, 1]], tank)]])).toEqual([
      ['Түлш', 'л', '2026-12-14', 50, 200, 150, 50, 125, 200, 2, 1, null],
    ]);
  });
  it('мэдрэгчгүй, утга ирээгүй, бүгд хасагдсан: 0 биш, шалтгаан', () => {
    expect(rowsOf([])).toEqual([[null, null, null, null, null, null, null, null, null, null, null, 'Мэдрэгч тохируулаагүй']]);
    expect(rowsOf([[volts, []]])[0]?.at(-1)).toBe('Энэ хугацаанд утга ирээгүй');
    expect(rowsOf([[volts, group([[1, 1, 0, 0, false]])]])[0]).toEqual([
      'Тэжээл', 'В', '2026-12-15', null, null, null, null, null, null, 0, 1, expect.stringContaining('хасагдсан'),
    ]);
  });
  it('тоолуурт дундаж, хүчдэлд өөрчлөлт алга; тийм/үгүй үгээр', () => {
    const odo = { ...volts, name: 'Гүйлт', kind: 'odometer' as const, unit: 'км' };
    const door = { ...volts, name: 'Хаалга', kind: 'digital' as const, unit: '' };
    expect(rowsOf([[odo, group([[0, 1, 100.123], [0, 2, 180.5]])], [volts, group([[0, 1, 27], [0, 2, 28.006]])], [door, group([[0, 1, 0], [0, 2, 1]])]])).toEqual([
      ['Гүйлт', 'км', '2026-12-14', 100.12, 180.5, 80.38, 100.12, null, 180.5, 2, 0, null],
      ['Тэжээл', 'В', '2026-12-14', 27, 28.01, null, 27, 27.5, 28.01, 2, 0, null],
      ['Хаалга', null, '2026-12-14', 'Үгүй', 'Тийм', null, 'Үгүй', null, 'Тийм', 2, 0, null],
    ]);
  });
  it('хоёр сав: нийлбэр зөвхөн хоёулаа утгатай өдөр; хувь, өөр нэгж нэмэгдэхгүй', () => {
    const tank = (name: string, unit = 'л'): ReportSensor => ({ ...volts, name, kind: 'fuel_level', unit });
    const a = group([[0, 1, 100], [0, 2, 80], [1, 3, 80]]);
    const b = group([[0, 1, 50], [0, 2, 60]]);
    const total = (x: ReportSensor, y: ReportSensor) => rowsOf([[x, a], [y, b]]).slice(3);
    expect(total(tank('1'), tank('2'))).toEqual([['Нийт түлш (2 сав)', 'л', '2026-12-14', 150, 140, -10, null, 145, null, null, null, null]]);
    for (const u of ['%', '', 'мм']) expect(total(tank('1', u === 'мм' ? 'л' : u), tank('2', u))).toEqual([]);
  });
  it('график: дутуу өдөр null, ганц өдөрт алга, 12-оос илүүг тоолно', () => {
    const list = sensorDays([volts], group([[0, 1, 27], [0, 2, 29], [2, 3, 28]]));
    const charts = new SensorCharts(['a', 'b', 'c']);
    for (let i = 0; i < 14; i++) charts.add(`М${String(i)}`, list);
    expect(charts.list).toHaveLength(12);
    expect(charts.more).toBe(2);
    expect(charts.list[0]).toEqual({ unit: 'М0', sensor: 'Тэжээл', measure: 'В', labels: ['a', 'b', 'c'], min: [27, null, 28], max: [29, null, 28], avg: [28, null, 28] });
    const one = new SensorCharts(['a']);
    one.add('М', list);
    expect(one.list).toEqual([]);
    expect(rangeScale(27.1, 28.4)).toEqual([27, 27.5, 28, 28.5]);
    expect(rangeScale(0, 0)).toEqual([-1, -0.5, 0, 0.5, 1]);
  });
  it('асуулгад хуваах: 10 мэдрэгч, 2000 цэгээс ихгүй', () => {
    const big = { ...volts, calibrations: [{ ...raw, table: Array.from({ length: 100 }, (_, x) => ({ x, y: x })) }] };
    const sizes = (n: number, s: ReportSensor) => batches(Array.from({ length: n }, () => s)).map((b) => [b.from, b.list.length]);
    expect(sizes(23, volts)).toEqual([[0, 10], [10, 10], [20, 3]]);
    const huge = { ...big, calibrations: Array.from({ length: 12 }, () => big.calibrations).flat() };
    expect(sizes(3, huge)).toEqual([[0, 1], [1, 1], [2, 1]]);
  });
});

describe('хаяг', () => {
  const stop = (at: string | null): Row => ['А', null, 0, 1, 1, null, at, null];
  it('ойр цэгийг нэг л асуугаад санана; координатгүй мөр хоосон', async () => {
    const asked: number[][] = [];
    const a = new Addresses((lat) => {
      asked.push(lat);
      return Promise.resolve(lat.map((x) => (x > 50 ? null : `х${String(x)}`)));
    });
    const rows = [stop('47.90001, 106.90001'), stop('47.90003, 106.89998'), stop(null), stop('55.00000, 90.00000')];
    await a.fill({ stops: rows });
    await a.fill({ stops: [stop('47.90002, 106.90000')] });
    expect(asked).toEqual([[47.9, 55]]);
    expect(rows.map((r) => cell('stops', r, 'point_place'))).toEqual(['х47.9', 'х47.9', null, null]);
  });
  it('PDF: хаягтай бол координатын, огт хаяггүй бол газрын багана хасагдана', () => {
    const t = (rows: Row[]) => forPrint({ title: '', columns: DEFS.stops.columns, rows, total: DEFS.stops.columns.map((_, i) => i), count: rows.length });
    const named = stop('47.9, 106.9');
    named[5] = 'СБД';
    const both = t([named, stop('55, 90')]);
    expect(both.columns.map((c) => c.key)).toEqual(['unit', 'plate', 'start', 'end', 'duration', 'point_place', 'moved_km']);
    expect(both.rows.map((r) => r[5])).toEqual(['СБД', '55, 90']);
    expect(both.total).toEqual([0, 1, 2, 3, 4, 5, 7]);
    const bare = t([stop('55, 90')]);
    expect(bare.columns.map((c) => c.key)).toEqual(['unit', 'plate', 'start', 'end', 'duration', 'point', 'moved_km']);
    expect(bare.rows).toEqual([['А', null, 0, 1, 1, '55, 90', null]]);
  });
});

describe('жолоочийн оноолт, чат', () => {
  const hour = 3_600_000;
  const from = Date.parse('2026-12-14T00:00:00Z');
  // 2 цаг тасралтгүй 60 км/ц.
  const p = points(Array.from({ length: 121 }, (_, i) => [i * 60, i * 1000, 60, null]), from + hour);
  const s = segment(p);
  const rows = (list: AssignmentRow[]) => assignmentRows(['М', null], list, p, s, from, from + 24 * hour, from + 12 * hour);

  it('ээлж солигдоход зайг цагаар хуваана, жолоочгүй нь тусдаа', () => {
    const out = rows([
      { driver_id: 'А', driver: 'А', start: from - hour, end: from + 1.5 * hour, source: 'manual' },
      { driver_id: 'Б', driver: 'Б', start: from + 1.5 * hour, end: from + 2 * hour, source: 'app' },
    ]);
    expect(out.map((r) => [r[2], r[5], Math.round(Number(r[6])), r[10], r[11]])).toEqual([
      ['А', 1.5 * hour, 30, 'Гараар', 'Тайлангийн хугацаанаас өмнө суусан'],
      ['Б', 0.5 * hour, 30, 'Аппаас', null],
      [null, null, 60, null, 'Жолооч оноогоогүй үед явсан'],
    ]);
    const total = daily(p, s, [from, from + 24 * hour])[0]?.km ?? 0;
    expect(out.reduce((a, r) => a + Number(r[6]), 0)).toBeCloseTo(total, 1);
  });
  it('одоо явж байгаа: ирээгүй цаг тооцохгүй; мэдээлэлгүй машинд ч оноолт гарна', () => {
    expect(rows([{ driver_id: 'А', driver: 'А', start: from, end: null, source: 'app' }])).toEqual([
      ['М', null, 'А', from, null, 12 * hour, expect.any(Number), expect.any(Number), 0, 60, 'Аппаас', 'Одоо хариуцаж байгаа'],
    ]);
    const none = points([]);
    const one = [{ driver_id: 'А', driver: 'А', start: from, end: from + hour, source: 'manual' }];
    expect(assignmentRows([], one, none, segment(none), from, from + 24 * hour, from + hour)[0]?.slice(3, 8)).toEqual([hour, 0, 0, 0, null]);
    expect(assignmentRows([], [], none, segment(none), from, from + 24 * hour, from + hour)).toEqual([]);
  });
  it('мессеж: зураг, файл, хожуу ирсэн, нэргүй диспетчер', () => {
    const m: ChatRow = { driver: 'А', written: from, received: from + 1000, sender: 'driver', author: null, body: 'Очлоо', file: null, order: 7, seen: true };
    expect(chatRows(['М'], [
      m, { ...m, body: null, received: from + hour, seen: false, order: null },
      { ...m, sender: 'staff', body: null, file: 'акт.pdf' }, { ...m, sender: 'staff', author: 'Болд' },
    ]).map((r) => r.slice(3))).toEqual([
      ['Жолооч', 'Очлоо', 7, 'Тийм', null], ['Жолооч', 'Зураг', null, 'Үгүй', from + hour],
      ['Диспетчер', 'Файл: акт.pdf', 7, 'Тийм', null], ['Болд', 'Очлоо', 7, 'Тийм', null],
    ]);
  });
});

describe('runReport', () => {
  const job: ReportJob = {
    tenant_id: 't', id: 'r', attempt: 1, tenant_name: 'A', tables: ['summary', 'stops'], scope_label: 'Бүх машин',
    from_date: '2026-12-14', to_date: '2026-12-14', timezone: 'Asia/Ulaanbaatar', created_at: new Date(), units_hidden: 1, language: 'mn', measures: METRIC,
    options: { speed_limit_kmh: 80, geofence_ids: [] },
    units: Array.from({ length: 7 }, (_, i) => ({ id: String(i), name: `M${String(i)}`, plate: null, ignition: true, stop_min: 5, stop_speed: 3 })),
  };
  const still = points([[0, 0, 0, null], [600, 0, 0, null]]);
  const o = { signal: new AbortController().signal, onProgress: () => undefined };
  /** Сонгоогүй хүснэгтийн эх өгөгдлийг уншихгүй. */
  const unused = {
    badTimes: () => Promise.reject(new Error('badTimes')),
    zones: () => Promise.reject(new Error('zones')),
    alerts: () => Promise.reject(new Error('alerts')),
    routes: () => Promise.reject(new Error('routes')),
    sensors: () => Promise.reject(new Error('sensors')),
    sensorBuckets: () => Promise.reject(new Error('sensorBuckets')),
    addresses: (lat: number[]) => Promise.resolve(lat.map(() => 'СБД, 8-р хороо')),
    assignments: () => Promise.reject(new Error('assignments')),
    chat: () => Promise.reject(new Error('chat')),
    harsh: () => Promise.reject(new Error('harsh')),
  };

  it('машины дарааллыг хадгалж, хуудас ба файл бичнэ', async () => {
    const put = new Map<string, Buffer>();
    const keys: string[] = [];
    const r = await runReport(
      job,
      {
        ...unused,
        // Сүүлийнх нь түрүүлж ирсэн ч дараалал хэвээр.
        points: async (_, id) => {
          await new Promise((done) => setTimeout(done, 10 - Number(id)));
          return id === '3' ? points([]) : still;
        },
        put: (k, b) => Promise.resolve(void put.set(k, b)),
      },
      keys,
      o,
    );
    expect(r).toMatchObject({ units: 7, units_hidden: 1, units_without_data: 1 });
    expect(r.tables.map((t) => [t.key, t.rows])).toEqual([['summary', 7], ['stops', 6]]);
    expect([...keys].sort()).toEqual([...put.keys()].sort());
    const page = JSON.parse(put.get('reports/t/r/1/summary/1.json')?.toString() ?? '[]') as Row[];
    expect(page.map((x) => x[0])).toEqual(['M0', 'M1', 'M2', 'M3', 'M4', 'M5', 'M6']);
    unzip(put.get('reports/t/r/1/report.xlsx') ?? Buffer.alloc(22));
    const stops = JSON.parse(put.get('reports/t/r/1/stops/1.json')?.toString() ?? '[]') as Row[];
    expect(cell('stops', stops[0], 'point_place')).toBe('СБД, 8-р хороо');
    expect(cell('stops', stops[0], 'point')).toMatch(/^\d+\.\d{5}, \d+\.\d{5}$/);
  });
  it('сонгосон хүснэгтийн эх өгөгдөл машин бүрээр', async () => {
    const seen: string[] = [];
    const r = await runReport(
      { ...job, tables: ['geofence_visits', 'events', 'last_data', 'routes', 'sensors', 'driver_assignments', 'chat'], units: job.units.slice(0, 2) },
      {
        // 0-р машин мэдрэгчгүй: түүхийг нь уншихгүй.
        sensors: (_, id) => Promise.resolve(id === '0' ? [] : [volts]),
        sensorBuckets: (_, id) => Promise.resolve(void seen.push(`sn${id}`)).then(() => []),
        addresses: unused.addresses,
        points: () => Promise.resolve(still),
        badTimes: (_, id) => Promise.resolve(void seen.push(`bad${id}`)).then(() => new Float64Array()),
        zones: () => Promise.resolve([]),
        alerts: (_, id) => Promise.resolve(void seen.push(`ev${id}`)).then(() => []),
        routes: (_, id) => Promise.resolve(void seen.push(`rt${id}`)).then(() => []),
        assignments: (_, id) => Promise.resolve(void seen.push(`as${id}`)).then(() => []),
        chat: (_, id) => Promise.resolve(void seen.push(`ch${id}`)).then(() => []),
        harsh: unused.harsh,
        put: () => Promise.resolve(),
      },
      [],
      o,
    );
    expect(seen.sort()).toEqual(['as0', 'as1', 'bad0', 'bad1', 'ch0', 'ch1', 'ev0', 'ev1', 'rt0', 'rt1', 'sn1']);
    expect(r.tables.map((t) => t.rows)).toEqual([0, 0, 2, 0, 2, 0, 0]);
  });
  it.each(['en', 'ru'] as const)('%s: хүснэгт, нүд, график, Excel, CSV бүгд тэр хэлээр', async (language) => {
    const t0 = Date.parse('2026-12-14T00:00:00Z');
    const min = 60_000;
    const put = new Map<string, Buffer>();
    // Зогсоод, хурдтай яваад, 10 минут тасраад, зогсоод, дахин яваад түр зогсоно; төгсгөлгүй.
    const drive = points([
      [0, 0, 0, true], [60, 0, 0, true], [600, 0, 0, true], [660, 1500, 90, true], [720, 3000, 95, true], [780, 4500, 90, true],
      [1500, 20_000, 90, true], [1560, 21_000, 50, true], [1620, 21_500, 0, false], [2400, 21_500, 0, false],
      [2460, 23_000, 50, true], [2520, 24_500, 0, true], [2620, 24_500, 0, true], [2680, 26_000, 50, true],
    ], t0);
    const stopAt = (n: number, more: Partial<RouteRow['stops'][number]>): RouteRow['stops'][number] => ({
      name: `S${String(n)}`, address: '', service_s: 60, leg_m: 100, plan_arrive: null, arrived: t0 + n * min, departed: null, manual: true, to: t0,
      orders: 1, open: 1, drops: 1, delivered: 1, failed: 1, proofs: 0, ...more,
    });
    const tank = (name: string): ReportSensor => ({ ...volts, name, kind: 'fuel_level', unit: 'L' });
    const seenBy = { driver: 'D', written: t0, received: t0 + 10 * min, order: 1, author: null, body: null, file: null, seen: true };
    const r = await runReport(
      { ...job, language, tables: [...TABLES], to_date: '2026-12-15', units: job.units.slice(0, 3).map((u, i) => (i === 1 ? { ...u, stop_min: 9 } : u)) },
      {
        points: (_, id) => Promise.resolve(id === '2' ? points([]) : drive),
        badTimes: (_, id) => Promise.resolve(Float64Array.of(t0 + (id === '1' ? 13 : 40) * min)),
        zones: () => Promise.resolve([{ ...toShape({ kind: 'circle', geometry: { type: 'Point', coordinates: [file.lon, file.lat0] }, radius_m: 500, width_m: null }), name: 'Z' }]),
        alerts: () => Promise.resolve(['info', 'warning', 'critical'].map((severity) => ({ rule: 'R', severity, start: t0, end: null, maxSpeed: 90, lat: 1, lon: 1, acknowledgedAt: null, acknowledgedBy: null }))),
        routes: () => Promise.resolve([{ date: '2026-12-14', start_at: t0, has_start: true, started_at: null, planned: false, stops: [
          stopAt(2, {}), stopAt(1, { delivered: 0, failed: 0, open: 0, drops: 0 }), stopAt(3, { arrived: null }),
        ] }]),
        sensors: (_, id) => Promise.resolve(id === '1' ? [] : [tank('T1'), tank('T2'), { ...tank('X'), kind: 'digital' as const }, tank('N')].slice(0, id === '0' ? 4 : 2)),
        sensorBuckets: (_, id) => Promise.resolve(id === '0' ? [...group([[0, 1, 5], [1, 1, 6]], volts, 0), ...group([[0, 1, 5], [1, 1, 1, 0, false]], volts, 1), ...group([[0, 1, 1]], volts, 2)] : []),
        assignments: () => Promise.resolve([
          { driver_id: 'D', driver: 'D', start: t0 - 20 * 60 * min, end: t0 + 5 * min, source: 'manual' }, { driver_id: 'E', driver: 'E', start: t0 + 25 * min, end: null, source: 'app' },
        ]),
        harsh: () => Promise.resolve(NO_HARSH),
        chat: () => Promise.resolve([{ ...seenBy, sender: 'driver' }, { ...seenBy, sender: 'staff', file: 'a.pdf', seen: false }]),
        addresses: (lat) => Promise.resolve(lat.map(() => null)),
        put: (k, b) => Promise.resolve(void put.set(k, b)),
      },
      [],
      o,
    );
    const xlsx = unzip(put.get('reports/t/r/1/report.xlsx') ?? Buffer.alloc(22));
    const all = [JSON.stringify(r), ...[...put].filter(([k]) => /\.(json|csv)$/.test(k)).map(([, b]) => b.toString('utf8')), ...xlsx.values()].join('\n');
    if (language === 'en') expect(all.match(/.{0,30}[\u0400-\u04ff]+/g)).toBeNull();
    // Орос, монгол бичиг адил: орчуулга нь өөр түлхүүр яг тэр чигээрээ үлдээгүйг шалгана.
    const same = Object.entries(catalog('ru')).filter(([k, v]) => v !== k && (all.includes(`"${k}"`) || all.includes(`>${k}<`)));
    expect(same).toEqual([]);
    expect(r.language).toBe(language);
    expect(r.tables.filter((x) => x.rows === 0).map((x) => x.key)).toEqual([]);
    expect(r.charts.length).toBeGreaterThan(4);
    const names = [...(xlsx.get('xl/workbook.xml') ?? '').matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1] ?? '');
    expect(names).toHaveLength(TABLES.length + 1);
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(names.length);
    for (const n of names) expect(n).toMatch(/^[^[\]:*?/\\]{1,31}$/);
  });
  it('миль, галлон: нүд, нийт дүн, толгой, график, тайлбар', async () => {
    const run = async (measures: ReportJob['measures'], language: ReportJob['language']) => {
      const put = new Map<string, Buffer>();
      const tank: ReportSensor = { ...volts, name: 'T', kind: 'fuel_level', unit: 'л' };
      const drive = points([[0, 0, 0, true], [600, 0, 0, true], [660, 1500, 90, true], [720, 3000, 95, true], [780, 4500, 90, true], [840, 4500, 0, false], [2400, 4500, 0, false]]);
      const r = await runReport(
        { ...job, language, measures, tables: ['summary', 'speeding', 'sensors'], units: job.units.slice(0, 3) },
        {
          ...unused, points: () => Promise.resolve(drive), sensors: () => Promise.resolve([tank]),
          sensorBuckets: () => Promise.resolve(group([[0, 1, 5], [1, 1, 6]], volts, 0)), put: (k, b) => Promise.resolve(void put.set(k, b)),
        },
        [], o,
      );
      const rows = (t: string) => JSON.parse(put.get(`reports/t/r/1/${t}/1.json`)?.toString() ?? '[]') as Row[];
      const xlsx = [...unzip(put.get('reports/t/r/1/report.xlsx') ?? Buffer.alloc(22)).values()].join('\n');
      return { r, rows, csv: put.get('reports/t/r/1/speeding.csv')?.toString() ?? '', xlsx, chart: r.charts.find((c) => c.key === 'km_unit') };
    };
    const [km, mi] = [await run(METRIC, 'mn'), await run({ distance: 'mi', volume: 'gal' }, 'en')];
    const n = (x: typeof km, t: 'summary' | 'speeding' | 'sensors', key: string): number => Number(cell(t, x.rows(t)[0], key));
    const total = (x: typeof km, key: string): number => Number(cell('summary', x.r.tables[0]?.total ?? undefined, key));
    expect(n(mi, 'summary', 'km')).toBeCloseTo(n(km, 'summary', 'km') / 1.609344, 1);
    expect([n(mi, 'speeding', 'max'), n(mi, 'speeding', 'limit')]).toEqual([59, 50]);
    expect(n(km, 'sensors', 'first') / n(mi, 'sensors', 'first')).toBeCloseTo(3.785, 1);
    expect(cell('sensors', mi.rows('sensors')[0], 'measure')).toBe('gal');
    expect(total(mi, 'km')).toBeCloseTo(total(km, 'km') / 1.609344, 1);
    expect(total(mi, 'drive')).toBe(total(km, 'drive'));
    expect(mi.csv).toContain('Limit, mph');
    expect(mi.chart?.unit).toBe('mi');
    expect(mi.chart?.values[0]?.[0]).toBeCloseTo((km.chart?.values[0]?.[0] ?? 0) / 1.609344, 1);
    expect(mi.r.sensor_charts.every((c) => c.measure === 'gal')).toBe(true);
    for (const s of ['Above 50 mph', 'below 1.9 mph', 'above 124 mph']) expect(mi.xlsx).toContain(s);
    expect([JSON.stringify(mi.r), mi.csv, mi.xlsx].join()).not.toMatch(/km\/h|, km\b/);
  });
  it.each(['mn', 'en', 'ru'] as const)('%s: зай, хурдны баганын нэр сонгосон нэгжээр төгсөнө', (lang) => {
    const t = translator(lang);
    const us = { distance: 'mi', volume: 'gal' } as const;
    for (const m of [METRIC, us])
      for (const def of Object.values(tableDefs(t, m)))
        for (const col of def.columns)
          if (col.type === 'km' || col.type === 'speed') {
            const unit = m === us ? t(col.type === 'km' ? 'миль' : 'миль/ц') : t(col.type === 'km' ? 'км' : 'км/ц');
            expect(col.label.endsWith(`, ${unit}`), col.label).toBe(true);
          }
    expect([speedText(80, METRIC, MN), speedText(3, us, MN, 1)]).toEqual(['80 км/ц', '1.9 миль/ц']);
    expect(['Л', 'литр.', 'L', 'км/ч', 'В', '%', ''].map((u) => localUnit(u, us, translator('en')).unit)).toEqual(['gal', 'gal', 'gal', 'mph', 'В', '%', '']);
  });
  it('бичилт унавал тайлан унана', async () => {
    const io = { ...unused, points: () => Promise.resolve(still), put: () => Promise.reject(new Error('S3')) };
    await expect(runReport(job, io, [], o)).rejects.toThrow('S3');
  });
  it('уншилтын алдаа, цуцлалт', async () => {
    const put = () => Promise.resolve();
    const io = { ...unused, points: () => Promise.reject(new ReportRejected('too_many_points')), put };
    await expect(runReport(job, io, [], o)).rejects.toMatchObject({ code: 'too_many_points' });
    const ctl = new AbortController();
    const slow = { ...unused, points: () => Promise.resolve(still), put };
    await expect(
      runReport(job, slow, [], { signal: ctl.signal, onProgress: () => { ctl.abort(new Error('цуцалсан')); } }),
    ).rejects.toThrow('цуцалсан');
  });
});

it('decodePoints: RowBinary', () => {
  const b = Buffer.alloc(29);
  b.writeBigInt64LE(1_797_206_400_123n, 0);
  b.writeDoubleLE(47.9, 8);
  b.writeDoubleLE(106.9, 16);
  b.writeFloatLE(Number.NaN, 24);
  b.writeInt8(-1, 28);
  const p = decodePoints(b);
  expect([p.length, p.t[0], p.lat[0], p.lon[0], p.speed[0], p.ign[0]]).toEqual([1, 1_797_206_400_123, 47.9, 106.9, Number.NaN, -1]);
  expect(() => decodePoints(b.subarray(1))).toThrow();
});

describe('stopText', () => {
  const u = (name: string, stop_min = 5, stop_speed = 3) => ({ id: name, name, plate: null, ignition: true, stop_min, stop_speed });
  it('ижил босго нэг өгүүлбэр, өөр босготой машиныг нэрлэнэ', () => {
    expect(stopText([u('А'), u('Б')])).toBe(
      'Хурд 3 км/ц-ээс бага, 5 минут ба түүнээс удаан. Түр зогсолт: 30 секундээс удаан ч энэ хугацаанд хүрээгүй.',
    );
    expect(stopText([u('В', 15, 6), u('А'), u('Б')])).toContain('удаан. В: хурд 6 км/ц-ээс бага, 15 минут ба түүнээс удаан. Түр');
    const many = Array.from({ length: 12 }, (_, i) => u(`М${String(i)}`, 10));
    expect(stopText([...many, ...Array.from({ length: 13 }, (_, i) => u(`А${String(i)}`))])).toContain('М9 болон өөр 2: хурд');
  });
});
