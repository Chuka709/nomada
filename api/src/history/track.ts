// Трекийн цэгийн хялбарчлал (Douglas–Peucker, метрээр). Цэгүүдийг эхний цэгийн орчимд equirectangular
// проекцоор метр болгоно — 31 хоногийн трекийн өргөрөгт (Монгол ≈ 41–52°) алдаа нь хүлцлээс хамаагүй бага.
// Давталтгүй (stack) — 10k цэгт рекурс гүнзгийрэхгүй.

export interface XY {
  lat: number;
  lon: number;
}

const R = 6_371_000;

/** Хадгалах цэгийн индексүүд (өсөхөөр). tolerance ≤ 0 эсвэл ≤ 2 цэг бол бүгд. */
export function simplifyIndexes(points: readonly XY[], toleranceM: number): number[] {
  const n = points.length;
  if (toleranceM <= 0 || n <= 2) return points.map((_, i) => i);
  const first = points[0];
  if (!first) return [];
  const k = Math.cos((first.lat * Math.PI) / 180);
  const x = points.map((p) => ((p.lon * Math.PI) / 180) * R * k);
  const y = points.map((p) => ((p.lat * Math.PI) / 180) * R);
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  const tol2 = toleranceM * toleranceM;
  for (let seg = stack.pop(); seg !== undefined; seg = stack.pop()) {
    const [a, b] = seg;
    const ax = x[a] ?? 0;
    const ay = y[a] ?? 0;
    const dx = (x[b] ?? 0) - ax;
    const dy = (y[b] ?? 0) - ay;
    const len2 = dx * dx + dy * dy;
    let best = -1;
    let bestD = tol2;
    for (let i = a + 1; i < b; i++) {
      const px = (x[i] ?? 0) - ax;
      const py = (y[i] ?? 0) - ay;
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (px * dx + py * dy) / len2));
      const ex = px - t * dx;
      const ey = py - t * dy;
      const d2 = ex * ex + ey * ey;
      if (d2 > bestD) {
        bestD = d2;
        best = i;
      }
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push([a, best], [best, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i] === 1) out.push(i);
  return out;
}
