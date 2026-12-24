// Мэдрэгчийн графикийн хуваарь, зам. React-гүй.
export interface Pt {
  t: number;
  min: number;
  max: number;
  last: number;
}
/** Бага–их утгыг багтаасан жигд хуваарь (1, 2, 5 × 10ⁿ). Тогтмол утга голд. */
export function scale(min: number, max: number, count = 4): { lo: number; hi: number; ticks: number[] } {
  const pad = max > min ? 0 : Math.max(1, Math.abs(max) * 0.1);
  const [a, b] = [min - pad, max + pad];
  const raw = (b - a) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 5, 10].find((m) => m * mag >= raw * 0.999) ?? 10) * mag;
  const lo = Math.floor(a / step + 1e-9) * step;
  const n = Math.max(1, Math.ceil((b - lo) / step - 1e-9));
  const ticks = Array.from({ length: n + 1 }, (_, i) => Number((lo + i * step).toPrecision(12)));
  return { lo, hi: ticks.at(-1) ?? b, ticks };
}

/** Утга дараагийн бичлэг хүртэл хэвээр; `gap`-аас удаан тасарвал шугам тасарна: хэмжээгүй үеийг хэмжсэн мэт харуулахгүй. */
export function paths(
  s: readonly Pt[],
  x: (t: number) => number,
  y: (v: number) => number,
  gap: number,
): { line: string; band: string } {
  const n = (v: number): string => v.toFixed(1);
  let line = '';
  let band = '';
  s.forEach((p, i) => {
    const prev = s[i - 1];
    line += prev && p.t - prev.t <= gap ? `H${n(x(p.t))}V${n(y(p.last))}` : `M${n(x(p.t))} ${n(y(p.last))}h0.5`;
    if (p.max > p.min) band += `M${n(x(p.t))} ${n(y(p.min))}V${n(y(p.max))}`;
  });
  return { line, band };
}
/** `t`-д хамгийн ойр цэг. */
export const nearest = (s: readonly Pt[], t: number): Pt | null =>
  s.reduce<Pt | null>((best, p) => (best && Math.abs(best.t - t) <= Math.abs(p.t - t) ? best : p), null);
