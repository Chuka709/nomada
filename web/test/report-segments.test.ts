// Газрын зургийн трек ба тайлан ижил зогсолт харуулна: API-ийн тайлантай хамтын жишээ (ADR-0020 §2).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findStops, type Track } from '../src/track/track-api';

const file = JSON.parse(readFileSync(join(__dirname, '../../schemas/report-segments/cases.json'), 'utf8')) as {
  lat0: number;
  lon: number;
  cases: {
    name: string;
    rule?: [number, number];
    points: [number, number, number | null, boolean | null][];
    stops: [number, number][];
  }[];
};

describe('findStops: schemas/report-segments/cases.json', () => {
  it.each(file.cases)('$name', ({ points, rule: [minMinutes, speedKmh] = [5, 3], stops }) => {
    const track = {
      length: points.length,
      t: Float64Array.from(points, (p) => p[0] * 1000),
      lat: Float64Array.from(points, (p) => file.lat0 + p[1] / 111_194.93),
      lon: Float64Array.from(points, () => file.lon),
      speed: Float32Array.from(points, (p) => p[2] ?? Number.NaN),
      ign: Int8Array.from(points, (p) => (p[3] === null ? -1 : p[3] ? 1 : 0)),
      stopRule: { minMinutes, speedKmh },
    } as unknown as Track;
    expect(findStops(track).map((s) => [s.start / 1000, s.end / 1000])).toEqual(stops);
  });
});
