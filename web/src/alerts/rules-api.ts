// Анхааруулгын дүрэм (M02, `/v1/alert-rules`): жагсаах, хадгалах, архивлах, түүхээр турших.
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';
import { SENSOR_KINDS } from '@/sensors/sensor-api';

export const Condition = z.discriminatedUnion('type', [
  z.object({ type: z.literal('speed'), over_kmh: z.number() }),
  z.object({
    type: z.literal('geofence'),
    state: z.enum(['inside', 'outside']),
    geofence_ids: z.array(z.string()),
    geofence_group_ids: z.array(z.string()),
  }),
  z.object({ type: z.literal('stopped') }),
  z.object({ type: z.literal('ignition'), on: z.boolean() }),
  z.object({ type: z.literal('moving') }),
  z.object({ type: z.literal('towing') }),
  z.object({ type: z.literal('power_cut') }),
  z.object({ type: z.literal('sos') }),
  z.object({ type: z.literal('gps_lost') }),
  z.object({ type: z.literal('sensor'), name: z.string(), op: z.enum(['above', 'below']), value: z.number() }),
  z.object({ type: z.literal('offline'), moving_min: z.number(), stopped_min: z.number() }),
]);
export type Condition = z.infer<typeof Condition>;

const Window = z.object({ days: z.array(z.number()), from: z.string(), to: z.string() });
export type Window = z.infer<typeof Window>;

const LOGIC = {
  match: z.enum(['all', 'any']),
  conditions: z.array(Condition),
  scope: z.object({ all: z.boolean(), unit_ids: z.array(z.string()), group_ids: z.array(z.string()) }),
  schedule: z.array(Window).nullable(),
  min_duration_s: z.number(),
  cooldown_s: z.number(),
};

export const AlertRule = z.object({
  id: z.string(),
  name: z.string(),
  severity: z.enum(['info', 'warning', 'critical']),
  enabled: z.boolean(),
  // Хуучин API-тай түр зэрэгцэх үед байхгүй байж болно.
  message: z.string().nullable().default(null),
  steps: z.array(z.string()).default([]),
  version: z.number(),
  can_edit: z.boolean(),
  /** Ачаалал: машин × жин. null — зарим машин нь харагдахгүй, эсвэл хуучин API. */
  cost: z.number().nullable().default(null),
  ...LOGIC,
});
export type AlertRule = z.infer<typeof AlertRule>;
export type Severity = AlertRule['severity'];
export type RuleLogic = Pick<AlertRule, keyof typeof LOGIC>;
export type RuleInput = Omit<AlertRule, 'id' | 'version' | 'can_edit' | 'cost'>;

const Preview = z.object({
  from: z.string(),
  to: z.string(),
  units_total: z.number(),
  units_checked: z.number(),
  units_without_ignition: z.number(),
  units_without_sensor: z.number(),
  alerts_total: z.number(),
  /** Ойролцоох хязгаар бүрийн тоо. Хуучин API-д байхгүй. */
  thresholds: z
    .object({
      kind: z.enum(['speed', 'sensor', 'duration']),
      condition: z.number().nullable(),
      current: z.number(),
      options: z.array(z.object({ value: z.number(), alerts: z.number() })),
    })
    .nullable()
    .default(null),
  units: z.array(z.object({ unit_id: z.string(), name: z.string(), alerts: z.number() })),
  examples: z.array(
    z.object({
      unit_id: z.string(),
      started_at: z.string(),
      notified_at: z.string(),
      ended_at: z.string().nullable(),
      max_speed_kmh: z.number().nullable(),
    }),
  ),
});
export type Preview = z.infer<typeof Preview>;

/** Дүрэмд сонгох мэдрэгч: ижил нэртэйг нэгтгэсэн. */
const RuleSensor = z.object({
  name: z.string(),
  kind: z.enum(SENSOR_KINDS),
  /** Нэгжүүд: нэгээс олон бол машинууд өөр өөр нэгжтэй. */
  units_of_measure: z.array(z.string()),
  unit_count: z.number(),
});
export type RuleSensor = z.infer<typeof RuleSensor>;

/** Асаалттай бүх дүрмийн ачаалал ба байгууллагын хязгаар. */
const RuleLoad = z.object({ cost: z.number(), limit: z.number() });
export type RuleLoad = z.infer<typeof RuleLoad>;

const path = (id: string): string => `alert-rules/${encodeURIComponent(id)}`;

export async function listRules(fetchFn: typeof fetch = fetch): Promise<{ data: AlertRule[]; load: RuleLoad | null }> {
  return parse(
    z.object({ data: z.array(AlertRule), load: RuleLoad.nullable().default(null) }),
    await call('alert-rules', {}, fetchFn),
  );
}
export async function listRuleSensors(fetchFn: typeof fetch = fetch): Promise<RuleSensor[]> {
  return parse(z.object({ data: z.array(RuleSensor) }), await call('alert-rules/sensors', {}, fetchFn)).data;
}
export async function createRule(r: RuleInput, fetchFn: typeof fetch = fetch): Promise<AlertRule> {
  return parse(AlertRule, await call('alert-rules', json('POST', r), fetchFn));
}
/** `version` — хэрэглэгчийн харсан хувилбар: хооронд нь өөр хүн өөрчилсөн бол 409. */
export async function updateRule(
  rule: Pick<AlertRule, 'id' | 'version'>,
  patch: Partial<RuleInput>,
  fetchFn: typeof fetch = fetch,
): Promise<AlertRule> {
  return parse(AlertRule, await call(path(rule.id), json('PATCH', { version: rule.version, ...patch }), fetchFn));
}
export async function archiveRule(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(path(id), { method: 'DELETE' }, fetchFn);
}
export async function previewRule(r: RuleLogic, fetchFn: typeof fetch = fetch): Promise<Preview> {
  return parse(Preview, await call('alert-rules/preview', json('POST', r), fetchFn));
}
