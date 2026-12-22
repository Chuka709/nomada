// Valhalla (ADR-0018)-ийн дуудлага: GPS цэгүүд → замын зураас. Зөвхөн координат, цаг явуулна (tenant, машингүй),
// биеийг логлохгүй. Дуудлага бүр хугацааны хязгаартай.
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { decodePolyline, type LonLat } from './polyline';

export class MapMatcherUnavailableError extends Error {
  constructor(options?: { cause?: unknown }) {
    super('Замын үйлчилгээ боломжгүй', options);
    this.name = 'MapMatcherUnavailableError';
  }
}

export interface GpsPoint {
  lat: number;
  lon: number;
  /** Unix мс. */
  t: number;
}

export interface MatchResult {
  shape: LonLat[];
  /** Замын хэсэг бүрийн `shape` дахь хүрээ. */
  edges: { begin: number; end: number }[];
  /** Оролтын цэг бүрд нэг; таараагүй бол null. */
  points: ({ lat: number; lon: number; edge: number; offsetM: number; breaksBefore: boolean; breaksAfter: boolean } | null)[];
}

const Response_ = z.object({
  shape: z.string(),
  edges: z.array(z.object({ begin_shape_index: z.number(), end_shape_index: z.number() })),
  matched_points: z.array(
    z.object({
      lat: z.number(),
      lon: z.number(),
      type: z.string(),
      edge_index: z.number().optional(),
      distance_from_trace_point: z.number().optional(),
      begin_route_discontinuity: z.boolean().optional(),
      end_route_discontinuity: z.boolean().optional(),
    }),
  ),
});
const Failure = z.object({ error_code: z.number() });
/** Эдгээр цэгт зам олдоогүй, эсвэл хэт урт: үйлчилгээний гэмтэл биш. */
const NO_MATCH = new Set([153, 154, 171, 172, 442, 443, 444]);

const ATTRIBUTES = [
  'shape',
  'edge.begin_shape_index',
  'edge.end_shape_index',
  'matched.point',
  'matched.type',
  'matched.edge_index',
  'matched.distance_from_trace_point',
  'matched.begin_route_discontinuity',
  'matched.end_route_discontinuity',
];

@Injectable()
export class MapMatcher {
  constructor(@Inject(ENV) private readonly env: Env) {}

  /** Хуудасны бүх хэсэгт нийтлэг хугацааны хязгаар. */
  deadline(): AbortSignal {
    return AbortSignal.timeout(this.env.VALHALLA_TIMEOUT_MS);
  }

  /** `null` — эдгээр цэгийн ойролцоо зам алга. */
  async match(points: readonly GpsPoint[], signal: AbortSignal): Promise<MatchResult | null> {
    let status: number;
    let body: unknown;
    try {
      const res = await fetch(new URL('/trace_attributes', this.env.VALHALLA_URL), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          shape: points.map((p) => ({ lat: p.lat, lon: p.lon, time: Math.round(p.t / 1000) })),
          costing: 'auto',
          shape_match: 'map_snap',
          filters: { attributes: ATTRIBUTES, action: 'include' },
        }),
        signal,
      });
      status = res.status;
      body = await res.json();
    } catch (err) {
      throw new MapMatcherUnavailableError({ cause: err });
    }
    if (status !== 200) {
      const f = Failure.safeParse(body);
      if (f.success && NO_MATCH.has(f.data.error_code)) return null;
      throw new MapMatcherUnavailableError({
        cause: new Error(`HTTP ${String(status)}, код ${f.success ? String(f.data.error_code) : '—'}`),
      });
    }
    const r = Response_.safeParse(body);
    if (!r.success || r.data.matched_points.length !== points.length) {
      throw new MapMatcherUnavailableError({ cause: new Error('хариуны хэлбэр буруу') });
    }
    const { edges } = r.data;
    return {
      shape: decodePolyline(r.data.shape),
      edges: edges.map((e) => ({ begin: e.begin_shape_index, end: e.end_shape_index })),
      points: r.data.matched_points.map((m) =>
        // Таараагүй цэгийн edge_index нь хүчингүй том тоо ирдэг.
        m.type === 'unmatched' || m.edge_index === undefined || m.edge_index >= edges.length
          ? null
          : {
              lat: m.lat,
              lon: m.lon,
              edge: m.edge_index,
              offsetM: m.distance_from_trace_point ?? Infinity,
              breaksBefore: m.end_route_discontinuity === true,
              breaksAfter: m.begin_route_discontinuity === true,
            },
      ),
    };
  }
}
