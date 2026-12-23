// Valhalla (ADR-0018): дараалсан цэгүүдийн хоорондох зам, хугацаа. Зөвхөн координат явуулна, биеийг логлохгүй.
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { decodePolyline, type LonLat } from './polyline';

export class RoutePlannerUnavailableError extends Error {
  constructor(options?: { cause?: unknown }) {
    super('Замын үйлчилгээ боломжгүй', options);
    this.name = 'RoutePlannerUnavailableError';
  }
}
export interface Leg {
  meters: number;
  seconds: number;
}
export interface PlannedPath {
  /** Хөрш хоёр цэг бүрд нэг. */
  legs: Leg[];
  path: LonLat[];
}

/** Valhalla-гийн `service_limits.auto.max_locations` (анхдагч). Үүнээс олон цэгийг хэсэглэж дуудна. */
export const MAX_LOCATIONS = 20;
const Response_ = z.object({
  trip: z.object({
    legs: z.array(z.object({ shape: z.string(), summary: z.object({ time: z.number(), length: z.number() }) })),
  }),
});
const Failure = z.object({ error_code: z.number() });
/** Ойролцоо зам алга, эсвэл холбогдохгүй, хэт хол: үйлчилгээний гэмтэл биш. */
const NO_ROUTE = new Set([153, 154, 170, 171, 441, 442, 443, 444]);

/** Хөрш хэсгүүд нэг цэгээр давхцана: хоорондох зам алдагдахгүй. */
export function chunks<T>(points: readonly T[], size = MAX_LOCATIONS): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < points.length - 1; i += size - 1) out.push(points.slice(i, i + size));
  return out;
}

@Injectable()
export class RoutePlanner {
  constructor(@Inject(ENV) private readonly env: Pick<Env, 'VALHALLA_URL' | 'VALHALLA_TIMEOUT_MS'>) {}

  /** `null` — цэгүүдийг замаар холбож чадахгүй. */
  async plan(points: readonly { lat: number; lon: number }[]): Promise<PlannedPath | null> {
    // Бүх хэсэгт нийтлэг хугацааны хязгаар.
    const signal = AbortSignal.timeout(this.env.VALHALLA_TIMEOUT_MS);
    const out: PlannedPath = { legs: [], path: [] };
    for (const part of chunks(points)) {
      const legs = await this.#route(part, signal);
      if (legs === null) return null;
      for (const l of legs) {
        out.legs.push({ meters: l.summary.length * 1000, seconds: l.summary.time });
        const shape = decodePolyline(l.shape);
        out.path.push(...(out.path.length > 0 ? shape.slice(1) : shape));
      }
    }
    return out;
  }

  async #route(points: readonly { lat: number; lon: number }[], signal: AbortSignal) {
    let status: number;
    let body: unknown;
    try {
      const res = await fetch(new URL('/route', this.env.VALHALLA_URL), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          locations: points.map((p) => ({ lat: p.lat, lon: p.lon })),
          costing: 'auto',
          units: 'kilometers',
          directions_type: 'none',
        }),
        signal,
      });
      status = res.status;
      body = await res.json();
    } catch (err) {
      throw new RoutePlannerUnavailableError({ cause: err });
    }
    if (status !== 200) {
      const f = Failure.safeParse(body);
      if (f.success && NO_ROUTE.has(f.data.error_code)) return null;
      throw new RoutePlannerUnavailableError({
        cause: new Error(`HTTP ${String(status)}, код ${f.success ? String(f.data.error_code) : '—'}`),
      });
    }
    const r = Response_.safeParse(body);
    if (!r.success || r.data.trip.legs.length !== points.length - 1) {
      throw new RoutePlannerUnavailableError({ cause: new Error('хариуны хэлбэр буруу') });
    }
    return r.data.trip.legs;
  }
}
