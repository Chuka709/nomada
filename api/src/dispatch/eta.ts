// Ирэх цагийн тооцоо (ADR-0021 §5). Сан, сүлжээтэй ажиллахгүй.
import { spanMs, segment, type Points } from '../reports/segments';
import { DRIVE_FACTOR, type LatLon } from '../routes/route-plan';
import type { Leg } from '../routing/route-planner';

/** Үүнээс хуучин байршлаар тооцохгүй. */
export const POSITION_MAX_AGE_MS = 10 * 60_000;

export interface EtaStop extends LatLon {
  id: string;
  service_s: number;
  arrived_at: string | null;
  departed_at: string | null;
  /** Дуусаагүй захиалгатай. */
  open: boolean;
  /** Цонх. */
  from: string | null;
  to: string | null;
}
export interface EtaInput {
  stops: readonly EtaStop[];
  /** Буцах газар. */
  back: LatLon | null;
}
export interface StopEta {
  id: string;
  arrive_at: string;
  to: string | null;
  late: boolean;
}

/** Очих ёстой цэгүүд: хүн аль хэдийн дууссан гэж тэмдэглэсэн цэг рүү явахгүй. */
export const remaining = (r: EtaInput): EtaStop[] => r.stops.filter((s) => s.open && s.arrived_at === null);

/** Зам тооцох цэгүүд: машинаас үлдсэн цэгүүдээр, эхлэл рүү буцах бол түүнийг оруулаад. */
export const etaPoints = (r: EtaInput, position: LatLon): LatLon[] => [position, ...remaining(r), ...(r.back ? [r.back] : [])];

/** `legs` нь `etaPoints`-ийн хөрш хос бүрд нэг. */
export function estimate(r: EtaInput, legs: readonly Leg[], factor: number, now: number): { end_at: string; stops: StopEta[] } {
  const ms = (i: number): number => (legs[i]?.seconds ?? 0) * factor * 1000;
  // Одоо зогсож буй цэг: ажлаа дуустал хөдлөхгүй. Төлөвлөснөөс удсан бол яг одоо хөдөлнө гэж үзнэ.
  let t = now;
  for (const s of r.stops) {
    if (!s.open || s.arrived_at === null || s.departed_at !== null) continue;
    const begin = Math.max(Date.parse(s.arrived_at), s.from === null ? 0 : Date.parse(s.from));
    t = Math.max(t, begin + s.service_s * 1000);
  }
  const left = remaining(r);
  const stops = left.map((s, i) => {
    const arrive = t + ms(i);
    t = Math.max(arrive, s.from === null ? 0 : Date.parse(s.from)) + s.service_s * 1000;
    return { id: s.id, arrive_at: new Date(arrive).toISOString(), to: s.to, late: s.to !== null && arrive > Date.parse(s.to) };
  });
  return { end_at: new Date(t + (r.back ? ms(left.length) : 0)).toISOString(), stops };
}

const MIN_TRIPS = 10;
export const MAX_TRIPS = 30;
/** Богино аялалд хашаанд эргэх, хаалга хүлээх нь давамгайлна: 5 машинд 3–5 дахин, урт замд 1.1–1.4 дахин удсан. */
const MIN_TRIP_KM = 10;
/** Явсан зам нь тооцсоноос үүнээс их зөрвөл өөр замаар явсан: хурдыг нь харьцуулж болохгүй. */
const SAME_ROAD = 0.2;

export interface TripSample {
  from: LatLon;
  to: LatLon;
  km: number;
  seconds: number;
}
/**
 * Бүрэн, тасралтгүй бүртгэгдсэн сүүлийн аяллууд, шинэ нь эхэндээ. Машины босгыг биш анхдагчийг: урт зогсолтыг аялалд
 * оруулдаг машин удаан явдаг мэт тооцогдоно.
 */
export function tripSamples(p: Points): TripSample[] {
  const at = (i: number): LatLon => ({ lat: p.lat[i] ?? 0, lon: p.lon[i] ?? 0 });
  return segment(p)
    .trips.filter((t) => t.cut === null && t.silentMs === 0 && t.km >= MIN_TRIP_KM)
    .slice(-MAX_TRIPS)
    .reverse()
    .map((t) => ({ from: at(t.i0), to: at(t.i1), km: t.km, seconds: spanMs(p, t) / 1000 }));
}

/** Бодит хугацаа / тооцсон хугацааны медиан, 1.0–1.6 дотор. Тулгаж болох аялал 10-аас цөөн бол анхдагч. */
export function driveFactor(pairs: readonly { trip: TripSample; road: Leg }[]): { factor: number; trips: number } {
  const ratios = pairs
    .filter(({ trip, road }) => road.seconds > 0 && Math.abs(road.meters / 1000 / trip.km - 1) <= SAME_ROAD)
    .map(({ trip, road }) => trip.seconds / road.seconds)
    .sort((a, b) => a - b);
  const n = ratios.length;
  if (n < MIN_TRIPS) return { factor: DRIVE_FACTOR, trips: n };
  const median = ((ratios[Math.floor((n - 1) / 2)] ?? 0) + (ratios[Math.floor(n / 2)] ?? 0)) / 2;
  return { factor: Math.min(1.6, Math.max(1, Math.round(median * 100) / 100)), trips: n };
}
