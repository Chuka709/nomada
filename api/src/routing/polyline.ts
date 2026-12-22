export type LonLat = [lon: number, lat: number];

/** Encoded polyline (6 орон, Valhalla) → координат. */
export function decodePolyline(s: string): LonLat[] {
  const out: LonLat[] = [];
  let i = 0;
  let lat = 0;
  let lon = 0;
  const next = (): number => {
    let shift = 0;
    let v = 0;
    let b: number;
    do {
      b = s.charCodeAt(i++) - 63;
      v |= (b & 31) << shift;
      shift += 5;
    } while (b >= 32);
    return v & 1 ? ~(v >> 1) : v >> 1;
  };
  while (i < s.length) {
    lat += next();
    lon += next();
    out.push([lon / 1e6, lat / 1e6]);
  }
  return out;
}
