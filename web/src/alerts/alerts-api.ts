// Анхааруулгын төв (M02, `/v1/alerts`): жагсаалт, тоо, дэлгэрэнгүй, хүлээн авах, тайлбар, хариуцагч.
import { z } from 'zod';
import { DeliveryStatus } from '@/notifications/notifications-api';
import { call, json, parse } from '@/geofences/geofence-api';
import { Kind } from '@/sensors/sensor-api';
import { Condition } from './rules-api';

export const Severity = z.enum(['info', 'warning', 'critical']);
const Person = z.object({ id: z.string(), name: z.string() });
export type Person = z.infer<typeof Person>;

/** Мэдэгдэх мөчийн нэр, нэгж, хязгаар ба хамгийн их хазайсан утга. */
export const AlertSensor = z.object({
  name: z.string(),
  kind: Kind,
  unit: z.string(),
  op: z.enum(['above', 'below']),
  limit: z.number(),
  value: z.number(),
});
export type AlertSensor = z.infer<typeof AlertSensor>;

export const Alert = z.object({
  id: z.string(),
  rule_id: z.string(),
  // Маршрут хоцрох мэдэгдэл; хуучин API-тай түр зэрэгцэх үед байхгүй байж болно.
  route_id: z.string().nullable().default(null),
  rule_name: z.string(),
  severity: Severity,
  unit: z.object({
    id: z.string(),
    name: z.string(),
    plate_number: z.string().nullable(),
    type: z.string(),
    icon: z.string().nullable(),
    color: z.string().nullable(),
  }),
  started_at: z.iso.datetime(),
  fired_at: z.iso.datetime(),
  ended_at: z.iso.datetime().nullable(),
  location: z.object({ lat: z.number(), lon: z.number() }).nullable(),
  max_speed_kmh: z.number().nullable(),
  // Хуучин API-тай түр зэрэгцэх үед байхгүй байж болно.
  sensors: z.array(AlertSensor).default([]),
  /** Дүрмийн өөрийн текст, үүсэх мөчид бөглөсөн. */
  message: z.string().nullable().default(null),
  late: z.boolean(),
  /** Дүрмийг өнгөрсөн хугацаанд дахин тооцоход үүссэн; хэнд ч мэдэгдээгүй. */
  recomputed: z.boolean().default(false),
  acknowledged_at: z.iso.datetime().nullable(),
  acknowledged_by: Person.nullable(),
  assignee: Person.nullable(),
});
export type Alert = z.infer<typeof Alert>;

const Action = z.object({
  id: z.string(),
  type: z.enum(['acknowledged', 'assigned', 'unassigned', 'commented']),
  at: z.iso.datetime(),
  user: Person,
  assignee: Person.nullable(),
  comment: z.string().nullable(),
});
export type Action = z.infer<typeof Action>;

export const AlertDetail = Alert.extend({
  /** Дахин тооцоход дүрэмд таарахаа больж жагсаалтаас хасагдсан. */
  superseded_at: z.string().nullable().default(null),
  match: z.enum(['all', 'any']),
  // Хуучин хувилбарын танихгүй нөхцөл дэлгэрэнгүйг нээхэд саад болохгүй.
  conditions: z.array(Condition).catch([]),
  can_act: z.boolean(),
  // Хуучин API-тай түр зэрэгцэх үед талбар байхгүй байж болно.
  deliveries: z
    .array(
      z.object({
        channel: z.string(),
        status: DeliveryStatus,
        fallback: z.boolean(),
        error: z.string().nullable(),
        at: z.string(),
        recipient: z.string(),
      }),
    )
    .default([]),
  actions: z.array(Action),
});
export type AlertDetail = z.infer<typeof AlertDetail>;

const Page = z.object({ data: z.array(Alert), next_cursor: z.string().nullable() });
export type AlertPage = z.infer<typeof Page>;

export type StatusFilter = 'new' | 'acknowledged' | 'all';
export interface AlertQuery {
  status?: StatusFilter;
  severity?: Alert['severity'] | undefined;
  rule_id?: string | undefined;
  unit_id?: string;
  from?: string | undefined;
  to?: string | undefined;
  assignee?: 'me' | undefined;
  after?: string | undefined;
  limit?: number;
}
export const search = (q: object): string => {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined) qs.set(k, String(v));
  return qs.toString();
};
export async function listAlerts(q: AlertQuery, fetchFn: typeof fetch = fetch): Promise<AlertPage> {
  return parse(Page, await call(`alerts?${search(q)}`, {}, fetchFn));
}
/** `count` — сүүлийн 24 цагийн хүлээн аваагүй; `assigned` — надад оноосноос би хараахан хариу өгөөгүй. 100 — «99+». */
export async function countAlerts(fetchFn: typeof fetch = fetch): Promise<{ count: number; assigned: number }> {
  return parse(
    // `assigned` хуучин API-д байхгүй.
    z.object({ count: z.number().int().min(0), assigned: z.number().int().min(0).default(0) }),
    await call('alerts/count', {}, fetchFn),
  );
}
const path = (id: string): string => `alerts/${encodeURIComponent(id)}`;
export async function getAlert(id: string, fetchFn: typeof fetch = fetch): Promise<AlertDetail> {
  return parse(AlertDetail, await call(path(id), {}, fetchFn));
}
/** Буцаах утга: энэ хүсэлтээр хүлээн авсан нь (бусдыг өөр хүн аль хэдийн хүлээн авсан). */
export async function acknowledgeAlerts(ids: string[], fetchFn: typeof fetch = fetch): Promise<string[]> {
  return parse(
    z.object({ acknowledged_ids: z.array(z.string()) }),
    await call('alerts/acknowledge', json('POST', { ids }), fetchFn),
  ).acknowledged_ids;
}
export async function commentAlert(id: string, comment: string, fetchFn: typeof fetch = fetch): Promise<AlertDetail> {
  return parse(AlertDetail, await call(`${path(id)}/comments`, json('POST', { comment }), fetchFn));
}
export async function listAssignees(id: string, fetchFn: typeof fetch = fetch): Promise<Person[]> {
  return parse(z.object({ data: z.array(Person) }), await call(`${path(id)}/assignees`, {}, fetchFn)).data;
}
export async function assignAlert(
  id: string,
  userId: string | null,
  fetchFn: typeof fetch = fetch,
): Promise<AlertDetail> {
  return parse(AlertDetail, await call(`${path(id)}/assignee`, json('PUT', { user_id: userId }), fetchFn));
}
