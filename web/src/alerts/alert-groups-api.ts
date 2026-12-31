// Бүлэглэсэн жагсаалт (`/v1/alerts/groups`). Тусдаа файл: `alerts-api` бүх хуудсын дээд цэсэнд ачаалагддаг.
import { z } from 'zod';
import { call, parse } from '@/geofences/geofence-api';
import { userZone } from '@/ui/zone';
import { Alert, type AlertQuery, listAlerts, search } from './alerts-api';

/** Нэг машин, дүрэм, түвшин, өдрийн анхааруулгууд. */
const AlertGroup = z.object({
  latest: Alert,
  count: z.number().int(),
  new_count: z.number().int(),
  first_at: z.iso.datetime(),
});
export type AlertGroup = z.infer<typeof AlertGroup>;
const GroupPage = z.object({ data: z.array(AlertGroup), next_cursor: z.string().nullable() });
export type AlertGroupPage = z.infer<typeof GroupPage>;

export async function listAlertGroups(q: AlertQuery, fetchFn: typeof fetch = fetch): Promise<AlertGroupPage> {
  return parse(GroupPage, await call(`alerts/groups?${search({ ...q, timezone: userZone() })}`, {}, fetchFn));
}
/** Маршрутын мэдэгдэлд дүрэм байхгүй (API-ийн `NO_RULE`): үргэлж ганцаараа. */
const NO_RULE = '00000000-0000-0000-0000-000000000000';
/** Бүлгийн гишүүд, шинэ нь эхэнд. Харснаас хойш ирсэн нь орохгүй: хараагүйг хүлээн авахгүй. */
export async function groupMembers(
  g: AlertGroup,
  q: Pick<AlertQuery, 'status' | 'assignee'>,
  fetchFn: typeof fetch = fetch,
): Promise<Alert[]> {
  const { latest } = g;
  if (g.count === 1 || latest.rule_id === NO_RULE) return [latest];
  const out: Alert[] = [];
  let after: string | undefined;
  do {
    const page = await listAlerts(
      {
        ...q,
        severity: latest.severity,
        rule_id: latest.rule_id,
        unit_id: latest.unit.id,
        from: g.first_at,
        to: new Date(Date.parse(latest.fired_at) + 1).toISOString(),
        after,
        limit: 200,
      },
      fetchFn,
    );
    out.push(...page.data);
    after = page.next_cursor ?? undefined;
  } while (after !== undefined);
  return out;
}
