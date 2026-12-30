// Дүрмийн шалгалт (ADR-0019): stream-тэй нийтлэг жишээнүүд, геозоны зай, цагийн хуваарь.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluate, type RuleSpec, scheduleCheck } from '../../src/alerts/evaluate';
import { alertId } from '../../src/alerts/recomputer';
import { CreateBody, MESSAGE_VARIABLES } from '../../src/alerts/rule-schema';
import { unblocked } from '../../src/alerts/unblocked';
import { toShape, zoneDistanceM, zoneIndex } from '../../src/alerts/zones';

type Zone = Parameters<typeof toShape>[0];
const file = JSON.parse(readFileSync(join(__dirname, '../../../schemas/alert-rules/cases.json'), 'utf8')) as {
  timezone: string;
  start: string;
  zones: Record<string, Zone>;
  cases: {
    name: string;
    rule: RuleSpec;
    zones?: string[];
    points: [number, number | null, number | null, number | null, boolean | null, (number | null)?, string?, (number | '-' | null)[]?][];
    until?: number;
    expect: [number, number, number | null][];
  }[];
};

describe('evaluate: schemas/alert-rules/cases.json', () => {
  const t0 = Date.parse(file.start);
  it.each(file.cases.map((c) => [c.name, c] as const))('%s', (_, c) => {
    const zones = (c.zones ?? []).map((k) => {
      const z = file.zones[k];
      if (!z) throw new Error(k);
      return toShape(z);
    });
    const points = c.points.map(([s, lat, lon, spd, ign, pwr, alarm, sensors]) => ({
      t: t0 + s * 1000,
      lat: lat ?? 0,
      lon: lon ?? 0,
      spd,
      ign,
      pwr: pwr ?? null,
      alarm: alarm ?? null,
      fix: lat !== null && !(lat === 0 && lon === 0),
      lost: lat === 0 && lon === 0,
      sensors: (sensors ?? []).map((v) => (v === null ? undefined : v === '-' ? null : v)),
    }));
    const until = c.until === undefined ? undefined : t0 + c.until * 1000;
    const rel = (t: number | null): number | null => (t === null ? null : (t - t0) / 1000);
    const got = evaluate(points, c.rule, zones, file.timezone, until).map((e) => [rel(e.start), rel(e.fired), rel(e.end)]);
    expect(got).toEqual(c.expect);
  });

  it('дээд хурд ба эхэлсэн байрлал', () => {
    const rule: RuleSpec = {
      match: 'all',
      conditions: [{ type: 'speed', over_kmh: 80 }],
      schedule: null,
      min_duration_s: 30,
      cooldown_s: 0,
    };
    const at = (s: number, spd: number, lat: number) => ({ t: s * 1000, lat, lon: 106.9, spd, ign: null });
    const [e] = evaluate([at(0, 99, 47), at(40, 85, 48), at(60, 97, 49), at(80, 20, 50)], rule, [], 'UTC');
    expect(e).toMatchObject({ lat: 47, maxSpeed: 99 });
  });
});

describe('дахин тооцоо', () => {
  it('id нь stream-ийн үүсгэсэнтэй ижил', () => {
    // Stream-ийн бодитоор гаргасан анхааруулга.
    expect(alertId('095829a3-c706-45ee-a75f-8396f356d142', 'ffc16cab-96ea-4f8c-ad43-b87317f9fdd6', 1798120772719)).toBe(
      '503b5b3d-99f9-3f5e-9a3f-e65edec94385',
    );
  });
  it('мэдрэгч бүрийн хамгийн их хазайсан утга, үйл явдал бүрд шинээр', () => {
    const rule: RuleSpec = {
      match: 'any',
      conditions: [
        { type: 'sensor', name: 'Т', op: 'above', value: 5 },
        { type: 'sensor', name: 'В', op: 'below', value: 22 },
      ],
      schedule: null,
      min_duration_s: 0,
      cooldown_s: 0,
    };
    const at = (s: number, a: number, b: number) => ({ t: s * 1000, lat: 47.9, lon: 106.9, spd: 0, ign: null, sensors: [a, b] });
    const got = evaluate([at(0, 6, 24), at(10, 9, 21), at(20, 7, 20), at(30, 1, 24), at(40, 5.5, 24)], rule, [], 'UTC');
    expect(got.map((e) => e.worst)).toEqual([[9, 20], [5.5, null]]);
  });
});

describe('zoneDistanceM', () => {
  const shared = JSON.parse(readFileSync(join(__dirname, '../../../schemas/alert-rules/zones.json'), 'utf8')) as {
    within_m: number;
    zones: Record<string, Zone>;
    cases: { name: string; zone: string; lat: number; lon: number; m: number | null }[];
  };
  it.each(shared.cases)('хуваалцсан жишээ: $zone, $name', ({ zone, lat, lon, m }) => {
    const shape = shared.zones[zone];
    if (!shape) throw new Error(zone);
    const got = zoneDistanceM(toShape(shape), { lat, lon }, shared.within_m);
    if (m === null) expect(got).toBe(Infinity);
    else if (m === 0) expect(got).toBe(0);
    else expect(Math.abs(got - m)).toBeLessThan(Math.max(0.5, m * 0.01));
  });

  const at = (lat: number, lon: number) => ({ lat, lon });
  const base = { radius_m: null, width_m: null };
  it('нүхтэй олон өнцөгт: дотор 0, нүхэнд ба гадна ирмэг хүртэлх зай', () => {
    const ring = (d: number) => [
      [106.9 - d, 47.9 - d],
      [106.9 + d, 47.9 - d],
      [106.9 + d, 47.9 + d],
      [106.9 - d, 47.9 + d],
      [106.9 - d, 47.9 - d],
    ];
    const z = toShape({ ...base, kind: 'polygon', geometry: { type: 'Polygon', coordinates: [ring(0.01), ring(0.001)] } });
    expect(zoneDistanceM(z, at(47.905, 106.9), 50)).toBe(0);
    expect(zoneDistanceM(z, at(47.9, 106.9), 50)).toBeCloseTo(74.5, 0);
    expect(zoneDistanceM(z, at(47.9102, 106.9), 50)).toBeCloseTo(22.2, 0);
    expect(zoneDistanceM(z, at(47.95, 106.9), 50)).toBe(Infinity);
  });
  it('зам: өргөний тал', () => {
    const z = toShape({
      ...base,
      kind: 'corridor',
      width_m: 100,
      geometry: { type: 'LineString', coordinates: [[106.9, 47.9], [106.95, 47.9]] },
    });
    expect(zoneDistanceM(z, at(47.9004, 106.92), 50)).toBe(0);
    expect(zoneDistanceM(z, at(47.9006, 106.92), 50)).toBeCloseTo(16.7, 0);
  });
});

describe('zoneIndex', () => {
  it('нүдээр шүүсэн ч зай нь бүх геозоноор тооцсонтой ижил', () => {
    const zones = Array.from({ length: 60 }, (_, i) => {
      const [lon, lat] = [106.8 + (i % 10) * 0.031, 47.8 + Math.floor(i / 10) * 0.027];
      return i % 2 === 0
        ? toShape({ kind: 'circle', radius_m: 100 + i * 40, width_m: null, geometry: { type: 'Point', coordinates: [lon, lat] } })
        : toShape({
            kind: 'corridor',
            radius_m: null,
            width_m: 200,
            geometry: { type: 'LineString', coordinates: [[lon, lat], [lon + 0.08, lat + 0.02]] },
          });
    });
    const near = zoneIndex(zones, 50);
    const nearest = (list: readonly (typeof zones)[number][], p: { lat: number; lon: number }): number =>
      Math.min(Infinity, ...list.map((z) => zoneDistanceM(z, p, 50)).filter((d) => d <= 50));
    let hits = 0;
    let checked = 0;
    for (let lat = 47.75; lat < 48; lat += 0.0031) {
      for (let lon = 106.75; lon < 107.25; lon += 0.0043) {
        const p = { lat, lon };
        const d = nearest(zones, p);
        if (nearest(near(p), p) !== d) expect.fail(`${String(lat)},${String(lon)}`);
        checked += near(p).length;
        if (d < Infinity) hits++;
      }
    }
    expect(hits).toBeGreaterThan(500);
    expect(checked).toBeGreaterThan(0);
  });
});

describe('unblocked', () => {
  function* work(steps: number): Generator<undefined, string> {
    for (let i = 0; i < steps; i++) {
      const until = performance.now() + 5;
      while (performance.now() < until);
      yield;
    }
    return 'ok';
  }
  it('урт тооцооны завсарт бусад ажил ажиллана', async () => {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 1);
    expect(await unblocked(work(40), () => undefined)).toBe('ok');
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(2);
  });
  it('шалгалт алдаа шидвэл зогсоно', async () => {
    const end = Date.now() + 50;
    const check = (): void => {
      if (Date.now() > end) throw new Error('хугацаа');
    };
    await expect(unblocked(work(1000), check)).rejects.toThrow('хугацаа');
  });
});

describe('scheduleCheck', () => {
  it('ижил эхлэл, төгсгөл — бүтэн өдөр; өөр өдөр биш', () => {
    const on = scheduleCheck([{ days: [6, 7], from: '00:00', to: '00:00' }], 'Asia/Ulaanbaatar');
    expect(on(Date.parse('2026-12-18T15:59:00Z'))).toBe(false); // Баасан 23:59
    expect(on(Date.parse('2026-12-18T16:00:00Z'))).toBe(true); // Бямба 00:00
    expect(on(Date.parse('2026-12-20T15:59:00Z'))).toBe(true); // Ням 23:59
    expect(on(Date.parse('2026-12-20T16:00:00Z'))).toBe(false);
  });
});

describe('мэдэгдлийн текст', () => {
  const body = (message?: unknown) =>
    CreateBody.safeParse({
      name: 'Хурд', severity: 'info', match: 'all', conditions: [{ type: 'sos' }], scope: { all: true }, schedule: null, min_duration_s: 0, cooldown_s: 0,
      ...(message === undefined ? {} : { message }),
    });
  it('хувьсагчдын жагсаалт гэрээтэй ижил', () => {
    expect(JSON.parse(readFileSync(join(__dirname, '../../../schemas/alert-rules/message-variables.json'), 'utf8'))).toEqual(MESSAGE_VARIABLES);
  });
  it('шалгалт', () => {
    expect(body().data?.message).toBeNull();
    expect(body(` ${MESSAGE_VARIABLES.map((v) => `{${v}}`).join(' ')} `).data?.message).toMatch(/^\{unit\}.*\{sensor\}$/);
    expect(body('{address}').error?.issues[0]?.message).toMatch(/танихгүй хувьсагч/);
    for (const bad of ['', '  ', '{unit', 'unit}', '{Unit}', '{{unit}}', 'а\nб', 'х'.repeat(301), 5]) expect(body(bad).success, String(bad)).toBe(false);
  });
});
