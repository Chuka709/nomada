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
  moving: z.boolean(),
  connection: z.object({ status: z.enum(['online', 'offline', 'never_connected']) }),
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

export type UnitStatus = 'moving' | 'stopped' | 'offline';

export function statusOf(s: UnitState): UnitStatus {
  if (s.connection.status !== 'online') return 'offline';
  return s.moving ? 'moving' : 'stopped';
}
