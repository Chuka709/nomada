// Centrifugo-гийн `units:<tenant>` / `groups:<tenant>:<group>` сувгийн мессеж → `UnitState`. Хэлбэр: stream/…/CentrifugoSink
// (`{"positions":[{unit_id, lat, lon, speed_kmh?, course_deg?, device_time, server_time, …}]}`).
import { z } from 'zod';
import type { UnitState } from '@/units/unit-state';

/** API-тай ижил (api/src/state/unit-state.ts): үүнээс хурдан бол «явж байна». */
export const MOVING_SPEED_KMH = 3;

const Position = z.object({
  unit_id: z.uuid(),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  speed_kmh: z.number().min(0).optional(),
  course_deg: z.number().optional(),
  device_time: z.iso.datetime({ offset: true }),
  /** Gateway хүлээж авсан цаг — «онлайн»-ыг үүгээр (хар хайрцгийн хуучин цэг ч шинэ мессеж). */
  server_time: z.iso.datetime({ offset: true }).optional(),
});

const Publication = z.object({ positions: z.array(z.unknown()).max(5000) });

/** Мессежийн хүчинтэй цэгүүд (шууд ирсэн тул `online`). Буруу цэгийг алгасна, мессеж бүхэлдээ буруу бол []. */
export function parsePublication(data: unknown, nowMs: number = Date.now()): UnitState[] {
  const p = Publication.safeParse(data);
  if (!p.success) return [];
  const out: UnitState[] = [];
  for (const raw of p.data.positions) {
    const r = Position.safeParse(raw);
    if (!r.success) continue;
    const speed = r.data.speed_kmh ?? null;
    out.push({
      unit_id: r.data.unit_id,
      device_time: r.data.device_time,
      position: {
        lat: r.data.lat,
        lon: r.data.lon,
        speed_kmh: speed,
        course_deg: r.data.course_deg === undefined ? null : Math.round(r.data.course_deg) % 360,
      },
      moving: speed !== null && speed >= MOVING_SPEED_KMH,
      connection: { status: 'online', last_message_at: r.data.server_time ?? new Date(nowMs).toISOString() },
    });
  }
  return out;
}
