// Тайлангийн газрын зургийн тойм: машин бүрийн хялбаршуулсан зам ба удаан зогсолт. Бүтэн түүхий зам биш: 500 машин,
// 93 хоног ч нэг файлд багтана. Нарийн замыг «Замын түүх» харуулна.
import { distanceM, type Points, segment, SILENT_MIN_MS, spanMs } from './segments';

import { type ReportUnit, usable } from './tables';

const MAX_VERTICES = 60_000;
const MAX_UNIT_VERTICES = 4_000;
const MAX_STOPS = 10_000;
const MAX_UNIT_STOPS = 300;
const START_TOLERANCE_M = 15;
const CHUNK = 1_000;
const M_PER_DEG = 111_195;

export interface MapUnit {
  id: string;
  name: string;
  /** Мэдээлэлтэй явсан хэсгүүд, `[lon, lat]`. */
  lines: [number, number][][];
  /** Холбоогүй үеийн шулуун зураас. */
  gaps: [number, number][][];
  /** `[lon, lat, эхлэл мс, төгсгөл мс]`, цагаар. */
  stops: [number, number, number, number][];
  /** Орхигдсон (богино) зогсолт. */
  stops_hidden: number;
}

/** Нэг хэсгийн Дуглас–Пекер. 1000 цэгийн хэсгээр: хамгийн муу үед ч n² болохгүй. */
export function simplify(p: Points, idx: readonly number[], toleranceM: number): number[] {
  const lat0 = p.lat[idx[0] ?? 0] ?? 0;
  const kx = M_PER_DEG * Math.cos((lat0 * Math.PI) / 180);
  const x = (i: number): number => (p.lon[idx[i] ?? 0] ?? 0) * kx;
  const y = (i: number): number => (p.lat[idx[i] ?? 0] ?? 0) * M_PER_DEG;
  const keep = new Uint8Array(idx.length);
  for (let s = 0; s < idx.length - 1; s += CHUNK) {
    const stack: [number, number][] = [[s, Math.min(s + CHUNK, idx.length - 1)]];
    for (let span = stack.pop(); span; span = stack.pop()) {
      const [a, b] = span;
      keep[a] = 1;
      keep[b] = 1;
      const [ax, ay] = [x(a), y(a)];
      const [dx, dy] = [x(b) - ax, y(b) - ay];
      const len2 = dx * dx + dy * dy;
      let worst = toleranceM * toleranceM;
      let at = -1;
      for (let i = a + 1; i < b; i++) {
        const [px, py] = [x(i) - ax, y(i) - ay];
        const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (px * dx + py * dy) / len2));
        const d = (px - t * dx) ** 2 + (py - t * dy) ** 2;
        if (d > worst) {
          worst = d;
          at = i;
        }
      }
      if (at > 0) stack.push([a, at], [at, b]);
    }
  }
  return idx.filter((_, i) => keep[i] === 1);
}

const round5 = (v: number): number => Math.round(v * 1e5) / 1e5;

export function mapUnit(u: ReportUnit, raw: Points, unitCount: number): MapUnit | null {
  if (raw.length === 0) return null;
  const p = usable(u, raw);
  const s = segment(p);
  const at = (i: number): [number, number] => [round5(p.lon[i] ?? 0), round5(p.lat[i] ?? 0)];
  const budget = Math.max(20, Math.min(MAX_UNIT_VERTICES, Math.floor(MAX_VERTICES / unitCount)));
  // Төсөвт багтахгүй олон тасалдлаас хамгийн холыг нь л тасархай зурна; богиныг нь замтай залгана.
  const silent: { k: number; m: number }[] = [];
  for (const trip of s.trips) {
    for (let k = trip.i0 + 1; k <= trip.i1; k++) {
      if ((p.t[k] ?? 0) - (p.t[k - 1] ?? 0) >= SILENT_MIN_MS) silent.push({ k, m: distanceM(p, k - 1, k) });
    }
  }
  const breaks = new Set(silent.sort((a, b) => b.m - a.m).slice(0, Math.floor(budget / 4)).map((x) => x.k));
  // Зогсолтын доторх GPS-ийн хэлбэлзлийг зурахгүй: аяллын цэгүүд, зогсолтоор залгаатай. Ингэснээр аялал хичнээн олон ч
  // хэсгийн тоо тасалдлаас л хамаарч, цэг төсвөөс хэтрэхгүй.
  let line: number[] = [];
  const lines = [line];
  const gaps: [number, number][][] = [];
  for (const trip of s.trips) {
    for (let k = trip.i0; k <= trip.i1; k++) {
      if (breaks.has(k)) {
        gaps.push([at(k - 1), at(k)]);
        line = [];
        lines.push(line);
      }
      line.push(k);
    }
  }
  let parts = lines.filter((l) => l.length > 1);
  for (let tol = START_TOLERANCE_M; tol < 1_000_000; tol *= 2) {
    parts = parts.map((l) => simplify(p, l, tol));
    if (parts.reduce((n, l) => n + l.length, 0) <= budget) break;
  }
  const maxStops = Math.max(5, Math.min(MAX_UNIT_STOPS, Math.floor(MAX_STOPS / unitCount)));
  const stops = [...s.stops].sort((a, b) => spanMs(p, b) - spanMs(p, a)).slice(0, maxStops).sort((a, b) => a.i0 - b.i0);
  return {
    id: u.id,
    name: u.name,
    lines: parts.map((l) => l.map(at)),
    gaps,
    stops: stops.map((r) => [...at(r.i0), p.t[r.i0] ?? 0, p.t[r.i1] ?? 0]),
    stops_hidden: s.stops.length - stops.length,
  };
}
