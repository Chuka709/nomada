// Нэг анхааруулга: дэлгэрэнгүй, тайлбар, алхам, хариуцагч. `alerts-api` бүх хуудсын дээд цэсэнд ачаалагддаг тул тусдаа.
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';
import { DeliveryStatus } from '@/notifications/notifications-api';
import { Alert, Person } from './alerts-api';
import { Condition } from './rules-api';

const Action = z.object({
  id: z.string(),
  type: z.enum(['acknowledged', 'assigned', 'unassigned', 'commented']),
  at: z.iso.datetime(),
  user: Person,
  assignee: Person.nullable(),
  comment: z.string().nullable(),
  /** Арга хэмжээний алхам: true хийсэн, false тэмдэглэгээг авсан, null энгийн тайлбар. */
  step_done: z.boolean().nullable().default(null),
});
export type Action = z.infer<typeof Action>;

export const AlertDetail = Alert.extend({
  /** Дахин тооцоход дүрэмд таарахаа больж жагсаалтаас хасагдсан. */
  superseded_at: z.string().nullable().default(null),
  match: z.enum(['all', 'any']),
  // Хуучин хувилбарын танихгүй нөхцөл дэлгэрэнгүйг нээхэд саад болохгүй.
  conditions: z.array(Condition).catch([]),
  can_act: z.boolean(),
  steps: z
    .array(z.object({ text: z.string(), done: z.object({ at: z.string(), user: Person }).nullable() }))
    .default([]),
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

const path = (id: string): string => `alerts/${encodeURIComponent(id)}`;
export async function getAlert(id: string, fetchFn: typeof fetch = fetch): Promise<AlertDetail> {
  return parse(AlertDetail, await call(path(id), {}, fetchFn));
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
export async function setAlertStep(
  id: string,
  step: string,
  done: boolean,
  fetchFn: typeof fetch = fetch,
): Promise<AlertDetail> {
  return parse(AlertDetail, await call(`${path(id)}/steps`, json('PUT', { step, done }), fetchFn));
}
