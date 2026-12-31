// API-ийн `UnitState` (schemas/openapi/v1/components/resources.yaml) — газрын зурагт хэрэгтэй хэсэг.
// Хил дээр runtime-аар шалгана (docs/14): буруу мөр бүх жагсаалтыг унагахгүй, зөвхөн тэр машин алга болно.
import { z } from 'zod';

export const UnitState = z.object({
  unit_id: z.uuid(),
  device_time: z.string().nullable(),
  position: z
    .object({
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),
      speed_kmh: z.number().nullable(),
      course_deg: z.number().nullable(),
    })
    .nullable(),
  /** null — мэдээлэлгүй эсвэл асаалтын утас холбоогүй машин. */
  ignition: z.boolean().nullable().optional(),
  moving: z.boolean(),
  /** GPS дохиогүй эхний бичлэг; `position` нь түүнээс өмнөх байршил. */
  no_fix_since: z.string().nullable().optional(),
  gps_lost: z.boolean().optional(),
  connection: z.object({
    status: z.enum(['online', 'offline', 'never_connected']),
    /** Сервер сүүлд мессеж хүлээж авсан (gateway-ийн цаг). API-д заавал, клиентэд хуучин хариутай нийцэхийн тулд optional. */
    last_message_at: z.string().nullable().optional(),
  }),
});
export type UnitState = z.infer<typeof UnitState>;

export const StatePage = z.object({
  data: z.array(z.unknown()),
  next_cursor: z.string().nullable(),
});

/** Хүчинтэй мөрүүд ба хаягдсан мөрийн тоо. */
export function parseStates(rows: readonly unknown[]): { states: UnitState[]; rejected: number } {
  const states: UnitState[] = [];
  let rejected = 0;
  for (const row of rows) {
    const r = UnitState.safeParse(row);
    if (r.success) states.push(r.data);
    else rejected += 1;
  }
  return { states, rejected };
}

/** API-тай ижил (api/src/state/unit-state.ts): үүнээс хурдан бол хөдөлгөөнтэй. */
export const MOVING_SPEED_KMH = 3;

/** API-тай ижил (api/src/state/unit-state.ts): сүүлийн мессежээс хойш үүнээс удвал `offline`. */
export const ONLINE_WINDOW_MS = 15 * 60_000;

/** API-тай ижил (api/src/state/unit-state.ts): GPS дохиогүй бичлэг ийм удаан үргэлжилбэл `gps_lost`. */
export const GPS_LOST_MS = 5 * 60_000;

/** Байршилтай сүүлийн бичлэг ойролцоогоор хэзээ ирсэн (мс): GPS-гүй болсон бол түүнээс өмнөх үе. */
export function lastFixMs(s: UnitState): number | null {
  const t = Date.parse(s.no_fix_since ?? s.device_time ?? '');
  return Number.isNaN(t) ? null : t;
}
/** Сүүлийн мессежийн цаг (мс); мэдэгдэхгүй бол `device_time`, тэр ч үгүй бол null. */
export function lastSeenMs(s: UnitState): number | null {
  const t = Date.parse(s.connection.last_message_at ?? s.device_time ?? '');
  return Number.isNaN(t) ? null : t;
}

export type UnitStatus = 'moving' | 'idle' | 'stopped' | 'no_gps' | 'offline';

export function statusOf(s: UnitState): UnitStatus {
  if (s.connection.status !== 'online') return 'offline';
  if (s.gps_lost) return 'no_gps';
  if (s.moving) return 'moving';
  return s.ignition ? 'idle' : 'stopped';
}

/** Сүүлийн хурд нь одоогийнх: холболттой, GPS дохиотой. */
export const isLive = (s: UnitStatus | 'never'): boolean => s === 'moving' || s === 'idle' || s === 'stopped';
