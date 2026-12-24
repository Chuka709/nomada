// Аялал, зогсолтыг API-ийн хэлбэрт: тооцоо нь тайлантай нэг (`reports/segments.ts`, ADR-0020 §2), тул тоо нь зөрөхгүй.
import { createHash } from 'node:crypto';
import { type Points, segment, spanMs, type StopRule } from '../reports/segments';
import { average, km, speed } from '../reports/tables';

export type TripKind = 'trip' | 'stop';
export interface LatLon {
  lat: number;
  lon: number;
}
export interface TripView {
  id: string;
  unit_id: string;
  kind: TripKind;
  start_at: string;
  end_at: string | null;
  open_start: boolean;
  start_position: LatLon;
  end_position: LatLon | null;
  duration_s: number;
  distance_km: number | null;
  silent_km: number | null;
  avg_speed_kmh: number | null;
  max_speed_kmh: number | null;
  short_stops: number | null;
}

/** Машин, төрөл, эхэлсэн мөчөөс тогтмол гарна: ижил аяллыг дахин татахад ижил id (хадгалдаггүй тул санд байхгүй). */
export function tripId(unitId: string, kind: TripKind, startMs: number): string {
  const b = createHash('sha256').update(`${unitId}|${kind}|${String(startMs)}`).digest().subarray(0, 16);
  b.writeUInt8((b.readUInt8(6) & 0x0f) | 0x80, 6);
  b.writeUInt8((b.readUInt8(8) & 0x3f) | 0x80, 8);
  return b.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

/** Нэг машины аялал, зогсолт, эхэлсэн цагаар. `p` — `usable()`-ээр шүүсэн цэгүүд. */
export function tripViews(unitId: string, p: Points, rule: StopRule, kind?: TripKind): TripView[] {
  const s = segment(p, rule);
  const last = p.length - 1;
  const at = (i: number): number => p.t[i] ?? 0;
  const point = (i: number): LatLon => ({ lat: p.lat[i] ?? 0, lon: p.lon[i] ?? 0 });
  const view = (k: TripKind, r: { i0: number; i1: number }, openStart: boolean, openEnd: boolean) => ({
    id: tripId(unitId, k, at(r.i0)),
    unit_id: unitId,
    kind: k,
    start_at: new Date(at(r.i0)).toISOString(),
    end_at: openEnd ? null : new Date(at(r.i1)).toISOString(),
    open_start: openStart,
    start_position: point(r.i0),
    end_position: openEnd ? null : point(r.i1),
    duration_s: Math.round(spanMs(p, r) / 1000),
  });
  const out: TripView[] = [];
  if (kind !== 'stop') {
    for (const t of s.trips) {
      out.push({
        ...view('trip', t, t.cut === 'start' || t.cut === 'both', t.cut === 'end' || t.cut === 'both'),
        distance_km: km(t.km),
        silent_km: km(t.silentKm),
        avg_speed_kmh: average(t.km - t.silentKm, spanMs(p, t) - t.silentMs, t.maxSpeed),
        max_speed_kmh: speed(t.maxSpeed),
        short_stops: t.shortStops,
      });
    }
  }
  if (kind !== 'trip') {
    for (const r of s.stops) {
      out.push({
        ...view('stop', r, r.i0 === 0, r.i1 === last),
        distance_km: null, silent_km: null, avg_speed_kmh: null, max_speed_kmh: null, short_stops: null,
      });
    }
  }
  return out.sort((a, b) => (a.start_at < b.start_at ? -1 : a.start_at > b.start_at ? 1 : 0));
}
