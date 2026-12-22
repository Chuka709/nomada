import { z } from 'zod';
import { Uuid } from '../alerts/rule-schema';
import { TABLES } from './tables';

export const MAX_UNITS = 500;
/** Тайлангийн сонголт: захиалга ба загварт ижил. */
export const Selection = z.strictObject({
  tables: z
    .array(z.enum(TABLES, { error: 'tables: танигдаагүй хүснэгт' }))
    .min(1, { error: 'tables: дор хаяж нэг хүснэгт сонгоно' })
    .max(TABLES.length)
    .transform((v) => TABLES.filter((k) => v.includes(k))),
  scope: z.strictObject({
    all: z.boolean().default(false),
    unit_ids: z.array(Uuid).max(MAX_UNITS, { error: `scope: ${String(MAX_UNITS)}-аас олон машин` }).default([]),
    group_ids: z.array(Uuid).max(200).default([]),
  }),
  /** `speeding` хүснэгтэд. */
  speed_limit_kmh: z.int().min(5).max(200, { error: 'speed_limit_kmh: 5–200' }).default(80),
  /** `geofence_visits` хүснэгтэд. Хоосон бол бүх геозон. */
  geofence_ids: z
    .array(Uuid)
    .max(500, { error: 'geofence_ids: 500-аас олон геозон' })
    .default([])
    .transform((v) => [...new Set(v)]),
});
