// Маршрутын оролт ба цагийн тооцоо (ADR-0021 §1, §5). Сан, сүлжээтэй ажиллахгүй.
import { z } from 'zod';
import { time } from '../orders/order-data';
import type { LonLat } from '../routing/polyline';
import type { PlannedPath } from '../routing/route-planner';
import { simplifyIndexes } from '../history/track';

export const MAX_STOPS = 100;
/** Нэг цэгт нэгтгэсэн захиалгуудын хаяг хоорондоо хэр хол байж болох. */
export const SAME_STOP_M = 100;
/** Анхдагч радиус (ADR-0021 §1): 100 м нь буруу тэмдэглэсэн хаягт очилтын тавны нэгийг алдана. */
export const STOP_RADIUS_M = 200;
/** Valhalla дутуу тооцдог: 5 машины бодит хугацаагаар (ADR-0021, хэмжилт 2). Машин бүрийнх: unit_drive_factors. */
export const DRIVE_FACTOR = 1.2;
const PATH_TOLERANCE_M = 8;

export interface LatLon {
  lat: number;
  lon: number;
}
export type Action = 'pickup' | 'dropoff';

const Location = z.strictObject({
  lat: z.number({ error: 'lat: тоо байх ёстой' }).min(-90, { error: 'lat: -90…90' }).max(90, { error: 'lat: -90…90' }),
  lon: z.number({ error: 'lon: тоо байх ёстой' }).min(-180, { error: 'lon: -180…180' }).max(180, { error: 'lon: -180…180' }),
});
const StopBody = z.strictObject({
  /** Байгаа цэг; шинэ бол өгөхгүй. */
  id: z.guid({ error: 'stops.id: UUID биш' }).toLowerCase().optional(),
  service_min: z
    .number({ error: 'service_min: тоо байх ёстой' })
    .int({ error: 'service_min: бүхэл тоо' })
    .min(0, { error: 'service_min: 0-ээс багагүй' })
    .max(1440, { error: 'service_min: 1440-өөс ихгүй' })
    .default(10),
  orders: z
    .array(
      z.strictObject({
        order_id: z.guid({ error: 'order_id: UUID биш' }).toLowerCase(),
        action: z.enum(['pickup', 'dropoff'], { error: 'action: pickup эсвэл dropoff' }),
      }),
    )
    .min(1, { error: 'stops: цэг бүрд захиалга байх ёстой' })
    .max(500, { error: 'stops: нэг цэгт 500-аас ихгүй захиалга' }),
});
const SHAPE = {
  start_at: time('start_at'),
  start: z
    .strictObject({
      name: z.string().trim().min(1, { error: 'start.name: хоосон' }).max(500, { error: 'start.name: 500 тэмдэгтээс ихгүй' }),
      location: Location,
    })
    .nullable()
    .default(null),
  return_to_start: z.boolean({ error: 'return_to_start: true эсвэл false' }).default(false),
  stops: z
    .array(StopBody)
    .min(1, { error: 'stops: дор хаяж нэг цэг' })
    .max(MAX_STOPS, { error: `stops: ${String(MAX_STOPS)}-аас ихгүй` }),
};
const FULL = {
  ...SHAPE,
  unit_id: z.guid({ error: 'unit_id: UUID биш' }).toLowerCase(),
  note: z.string().trim().min(1).max(2000, { error: 'note: 2000 тэмдэгтээс ихгүй' }).nullable().default(null),
};
const returns = (b: { start: unknown; return_to_start: boolean }): boolean => b.start !== null || !b.return_to_start;
const RETURNS = { error: 'return_to_start: эхлэх газраа заана уу' };
export const CreateBody = z.strictObject(FULL).refine(returns, RETURNS);
export const ReplaceBody = z
  .strictObject({ ...FULL, version: z.number({ error: 'version: заавал' }).int() })
  .refine(returns, RETURNS);
export const PreviewBody = z
  .strictObject({ ...SHAPE, route_id: z.guid({ error: 'route_id: UUID биш' }).toLowerCase().optional(), unit_id: FULL.unit_id.optional() })
  .refine(returns, RETURNS);
export type StopInput = z.infer<typeof StopBody>;

/** Метр; хотын зайд хангалттай нарийвчлалтай (equirectangular). */
export function distanceM(a: LatLon, b: LatLon): number {
  const rad = Math.PI / 180;
  const x = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  return Math.hypot(x, (b.lat - a.lat) * rad) * 6_371_000;
}

/** Захиалга бүрийн үйлдэл яг нэг удаа, ачих нь буулгахаас өмнөх цэгт. Зөрчсөн захиалгын id ба шалтгаан, эсвэл `null`. */
export function sequenceError(
  stops: readonly StopInput[],
  expected: ReadonlyMap<string, readonly Action[]>,
): { orderId: string; message: string } | null {
  const at = new Map<string, Partial<Record<Action, number>>>();
  for (const [i, s] of stops.entries()) {
    for (const { order_id, action } of s.orders) {
      const seen = at.get(order_id) ?? {};
      if (seen[action] !== undefined) return { orderId: order_id, message: 'маршрутад давхардсан' };
      at.set(order_id, { ...seen, [action]: i });
    }
  }
  for (const [orderId, seen] of at) {
    const want = expected.get(orderId) ?? [];
    if (want.some((a) => seen[a] === undefined)) return { orderId, message: 'ачих, буулгах хоёр цэг хоёулаа хэрэгтэй' };
    if ((['pickup', 'dropoff'] as const).some((a) => seen[a] !== undefined && !want.includes(a))) {
      return { orderId, message: 'ачих цэггүй захиалга' };
    }
    if (seen.pickup !== undefined && seen.dropoff !== undefined && seen.pickup >= seen.dropoff) {
      return { orderId, message: 'ачих цэг нь буулгахаас өмнө байх ёстой' };
    }
  }
  return null;
}

export interface PlanInput {
  start_at: string;
  start: { location: LatLon } | null;
  return_to_start: boolean;
  stops: readonly { location: LatLon; service_s: number; from: string | null }[];
}
export interface Plan {
  distance_m: number;
  /** Зөвхөн явах хугацаа. */
  drive_s: number;
  end_at: string;
  path: LonLat[] | null;
  stops: { leg_m: number; leg_s: number; arrive_at: string; leave_at: string }[];
}

/** Зам тооцоход дамжих цэгүүд, дарааллаар. */
export const waypoints = (r: PlanInput): LatLon[] => [
  ...(r.start ? [r.start.location] : []),
  ...r.stops.map((s) => s.location),
  ...(r.start && r.return_to_start ? [r.start.location] : []),
];

/** Цонхоос эрт ирвэл эхлэхийг нь хүлээнэ. `road.legs` нь `waypoints`-ийн хөрш хос бүрд нэг. */
export function schedule(r: PlanInput, road: PlannedPath, factor = DRIVE_FACTOR): Plan {
  const legs = road.legs.map((l) => ({ m: l.meters, s: l.seconds * factor }));
  // Эхлэх газаргүй бол эхний цэг дээр start_at-д байна.
  const toStops = r.start ? legs : [{ m: 0, s: 0 }, ...legs];
  let t = Date.parse(r.start_at);
  const stops = r.stops.map((s, i) => {
    const leg = toStops[i] ?? { m: 0, s: 0 };
    const arrive = t + leg.s * 1000;
    const begin = s.from === null ? arrive : Math.max(arrive, Date.parse(s.from));
    t = begin + s.service_s * 1000;
    return { leg_m: leg.m, leg_s: leg.s, arrive_at: new Date(arrive).toISOString(), leave_at: new Date(t).toISOString() };
  });
  const back = r.return_to_start ? (toStops[r.stops.length]?.s ?? 0) : 0;
  const points = road.path.map(([lon, lat]) => ({ lat, lon }));
  const path = simplifyIndexes(points, PATH_TOLERANCE_M).flatMap((i): LonLat[] => {
    const p = points[i];
    return p ? [[Math.round(p.lon * 1e5) / 1e5, Math.round(p.lat * 1e5) / 1e5]] : [];
  });
  return {
    distance_m: legs.reduce((n, l) => n + l.m, 0),
    drive_s: legs.reduce((n, l) => n + l.s, 0),
    end_at: new Date(t + back * 1000).toISOString(),
    path: path.length > 1 ? path : null,
    stops,
  };
}

/** Цонх: тухайн цэгийн бүх захиалгын огтлолцол. */
export function stopWindow(items: readonly { from: string | null; to: string | null }[]): {
  from: string | null;
  to: string | null;
} {
  const froms = items.flatMap((i) => i.from ?? []).sort();
  const tos = items.flatMap((i) => i.to ?? []).sort();
  return { from: froms.at(-1) ?? null, to: tos[0] ?? null };
}

/** Гараар тэмдэглэсэн ирсэн, явсан. Бүтнээр нь солино; `null` — арилгана. */
export const VisitBody = z
  .strictObject({ arrived_at: time('arrived_at').nullable(), departed_at: time('departed_at').nullable() })
  .refine((b) => b.departed_at === null || (b.arrived_at !== null && Date.parse(b.departed_at) >= Date.parse(b.arrived_at)), {
    error: 'departed_at: ирсэн цагаас хойш байх ёстой',
  });

/** Сүүлийн тооцоо үүнээс хуучин бол «шинэ» гэж харуулахгүй: тооцогч процесс зогссон. */
const ETA_FRESH_MS = 5 * 60_000;
export const etaStale = (at: Date | null, error: string | null, now: number): boolean =>
  error !== null || at === null || now - at.getTime() > ETA_FRESH_MS;

const FAR_MS = 2 * 3_600_000;
const HALF_HOUR = 30 * 60_000;
/** 2 цагаас хол бол минут биш, нэг цагийн хүрээ (ADR-0021 §5): 14:47 → 14:30–15:30. Амралт тооцоогүй. */
export function etaRange(arrive: Date, computed: Date): { from: string; to: string } | null {
  if (arrive.getTime() - computed.getTime() <= FAR_MS) return null;
  const mid = Math.round(arrive.getTime() / HALF_HOUR) * HALF_HOUR;
  return { from: new Date(mid - HALF_HOUR).toISOString(), to: new Date(mid + HALF_HOUR).toISOString() };
}

/** Энэ цэгт ирэхэд өмнөх нь үлдсэн, эсвэл дараа нь очсон. */
export function outOfOrder(stops: readonly { arrived_at: Date | null; open: boolean }[], i: number): boolean {
  const here = stops[i]?.arrived_at;
  if (!here) return false;
  return stops.slice(0, i).some((s) => (s.arrived_at ? s.arrived_at > here : s.open));
}
