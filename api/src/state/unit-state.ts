// Valkey-ийн түүхий төлөв → OpenAPI `UnitState` (schemas/openapi/v1/components/resources.yaml).
import { z } from 'zod';
import type { RawState } from './state-store';

/** Сүүлийн мессеж үүнээс шинэ бол `online` (stream ~1 мин тутам seen_ms шинэчилнэ). */
export const ONLINE_WINDOW_MS = 15 * 60_000;
/** Үүнээс хурдан бол `moving` (GPS-ийн зогсонги чичиргээг тооцохгүй). Зөвхөн `online` үед — хуучин хурдаар биш. */
export const MOVING_SPEED_KMH = 3;
/** GPS дохиогүй бичлэгүүд ийм удаан үргэлжилбэл `gps_lost`: ганц нэг нь ердийн үзэгдэл (бодит өгөгдөлд ихэнх нь ганц). */
export const GPS_LOST_MS = 5 * 60_000;

// ValkeySink.positionNode — Java талын формат. Таарахгүй бол байршилгүй гэж үзнэ (хэзээ ч 500 биш).
const Pos = z.object({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  speed_kmh: z.number().min(0).optional(),
  course_deg: z.number().optional(),
  altitude_m: z.number().optional(),
  satellites: z.number().int().min(0).optional(),
  ignition: z.boolean().optional(),
  device_time: z.iso.datetime({ offset: true }),
  server_time: z.iso.datetime({ offset: true }),
});

export interface UnitState {
  unit_id: string;
  device_time: string | null;
  server_time: string | null;
  position: {
    lat: number;
    lon: number;
    altitude_m: number | null;
    speed_kmh: number | null;
    course_deg: number | null;
    satellites: number | null;
    hdop: null;
    valid: true;
  } | null;
  ignition: boolean | null;
  moving: boolean;
  /** GPS дохиогүй эхний бичлэг; сүүлийн бичлэг байршилтай бол null. */
  no_fix_since: string | null;
  gps_lost: boolean;
  /** Зөвхөн `address=true` гэж асуухад. */
  address?: string | null;
  connection: { status: 'online' | 'offline' | 'never_connected'; last_message_at: string | null };
  /** Жолоочийг харах эрхгүй бол байхгүй. */
  driver_id?: string | null;
}

function parsePos(raw: string | null): z.infer<typeof Pos> | null {
  if (raw === null) return null;
  try {
    const parsed = Pos.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function toUnitState(unitId: string, raw: RawState, nowMs: number): UnitState {
  const pos = parsePos(raw.pos);
  const seen = raw.seenMs === null ? NaN : Number(raw.seenMs);
  const seenValid = Number.isSafeInteger(seen) && seen > 0;
  const speed = pos?.speed_kmh ?? null;
  // Хуучин хувилбарын stream `nofix_*`-ийг арилгадаггүй: сүүлийн байршлаас хуучин бол үл тооно.
  const [noFixFrom, noFixMs] = [Number(raw.noFixFrom ?? NaN), Number(raw.noFixMs ?? NaN)];
  const noFix = noFixFrom <= noFixMs && noFixFrom > (pos ? Date.parse(pos.device_time) : 0);
  const gpsLost = noFix && noFixMs - noFixFrom >= GPS_LOST_MS;
  const status = !seenValid ? 'never_connected' : nowMs - seen <= ONLINE_WINDOW_MS ? 'online' : 'offline';
  return {
    unit_id: unitId,
    device_time: pos ? new Date(pos.device_time).toISOString() : null,
    server_time: pos ? new Date(pos.server_time).toISOString() : null,
    position: pos
      ? {
          lat: pos.lat,
          lon: pos.lon,
          altitude_m: pos.altitude_m ?? null,
          speed_kmh: speed,
          // Contract: 0–359 бүхэл.
          course_deg: pos.course_deg === undefined ? null : ((Math.round(pos.course_deg) % 360) + 360) % 360,
          satellites: pos.satellites ?? null,
          hdop: null,
          valid: true,
        }
      : null,
    ignition: pos?.ignition ?? null,
    moving: status === 'online' && !gpsLost && speed !== null && speed >= MOVING_SPEED_KMH,
    no_fix_since: noFix ? new Date(noFixFrom).toISOString() : null,
    gps_lost: gpsLost,
    connection: {
      status,
      last_message_at: seenValid ? new Date(seen).toISOString() : null,
    },
  };
}
