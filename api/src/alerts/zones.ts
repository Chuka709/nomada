// Цэгээс геозон хүртэлх зай (м): дотор бол 0. Геозоны хэмжээнд (≤ 100 км) цэгийг төвд авсан хавтгай проекц хангалттай.
type Pos = readonly number[];

/** OpenAPI `Geofence`-ийн геометр. */
export interface GeofenceShape {
  kind: 'polygon' | 'circle' | 'corridor';
  /** Polygon: цагирагууд; MultiPolygon: бүх полигоны цагираг хамт; тойрог/зам: нэг шугам. */
  lines: Pos[][];
  /** Тойргийн радиус эсвэл замын хагас өргөн. */
  reachM: number;
  /** [minLon, minLat, maxLon, maxLat] — `reachM`-ийг оруулаагүй. */
  box: [number, number, number, number];
}

const M_PER_DEG = (Math.PI / 180) * 6_371_000;

export function toShape(g: {
  kind: GeofenceShape['kind'];
  geometry: { type: string; coordinates: unknown };
  radius_m: number | null;
  width_m: number | null;
}): GeofenceShape {
  const c = g.geometry.coordinates;
  let lines: Pos[][];
  switch (g.geometry.type) {
    case 'Point':
      lines = [[c as Pos]];
      break;
    case 'LineString':
      lines = [c as Pos[]];
      break;
    case 'Polygon':
      lines = c as Pos[][];
      break;
    case 'MultiPolygon':
      lines = (c as Pos[][][]).flat();
      break;
    default:
      throw new Error(`геозоны хэлбэр: ${g.geometry.type}`);
  }
  const box: GeofenceShape['box'] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [lon = 0, lat = 0] of lines.flat()) {
    box[0] = Math.min(box[0], lon);
    box[1] = Math.min(box[1], lat);
    box[2] = Math.max(box[2], lon);
    box[3] = Math.max(box[3], lat);
  }
  const reachM = g.kind === 'circle' ? (g.radius_m ?? 0) : g.kind === 'corridor' ? (g.width_m ?? 0) / 2 : 0;
  return { kind: g.kind, lines, reachM, box };
}

const CELL_DEG = 0.05;
/**
 * Цэгийн ойролцоох (`within` м дотор байж болох) геозонууд. Машин дараалан нэг нүдэнд байдаг тул нүд бүрд нэг удаа шүүнэ:
 * цэг бүрийг мянган геозонтой тулгахгүй.
 */
export function zoneIndex(
  zones: readonly GeofenceShape[],
  within: number,
): (p: { lat: number; lon: number }) => readonly GeofenceShape[] {
  const cells = new Map<string, readonly GeofenceShape[]>();
  return (p) => {
    const x = Math.floor(p.lon / CELL_DEG);
    const y = Math.floor(p.lat / CELL_DEG);
    const key = `${String(x)}:${String(y)}`;
    let near = cells.get(key);
    if (!near) {
      const [w, s] = [x * CELL_DEG, y * CELL_DEG];
      const top = Math.min(89, Math.max(Math.abs(s), Math.abs(s + CELL_DEG)));
      const kx = Math.cos((top * Math.PI) / 180) * M_PER_DEG;
      near = zones.filter((z) => {
        const pad = (z.reachM + within) * 1.05;
        const [zw, zs, ze, zn] = z.box;
        return (
          s + CELL_DEG >= zs - pad / M_PER_DEG &&
          s <= zn + pad / M_PER_DEG &&
          w + CELL_DEG >= zw - pad / kx &&
          w <= ze + pad / kx
        );
      });
      cells.set(key, near);
    }
    return near;
  };
}

/** `within`-ээс хол нь тодорхой бол нарийн тооцохгүй, Infinity. */
export function zoneDistanceM(z: GeofenceShape, p: { lat: number; lon: number }, within: number): number {
  const kx = Math.cos((p.lat * Math.PI) / 180) * M_PER_DEG;
  // Уртрагийн градус хойшоо богиносдог тул хайрцгийг бага зэрэг илүү тэлнэ.
  const pad = (z.reachM + within) * 1.05;
  const [w, s, e, n] = z.box;
  if (p.lat < s - pad / M_PER_DEG || p.lat > n + pad / M_PER_DEG || p.lon < w - pad / kx || p.lon > e + pad / kx) {
    return Infinity;
  }
  let best = Infinity;
  let inside = false;
  for (const line of z.lines) {
    let ax = ((line[0]?.[0] ?? 0) - p.lon) * kx;
    let ay = ((line[0]?.[1] ?? 0) - p.lat) * M_PER_DEG;
    if (line.length === 1) best = Math.min(best, Math.hypot(ax, ay));
    for (let i = 1; i < line.length; i++) {
      const bx = ((line[i]?.[0] ?? 0) - p.lon) * kx;
      const by = ((line[i]?.[1] ?? 0) - p.lat) * M_PER_DEG;
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const k = len2 === 0 ? 0 : Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2));
      best = Math.min(best, Math.hypot(ax + k * dx, ay + k * dy));
      if (z.kind === 'polygon' && ay > 0 !== by > 0 && ax - (ay * dx) / dy > 0) inside = !inside;
      ax = bx;
      ay = by;
    }
  }
  return inside ? 0 : Math.max(0, best - z.reachM);
}
