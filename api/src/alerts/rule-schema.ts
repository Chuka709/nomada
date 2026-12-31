import { z } from 'zod';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const Uuid = z.string().toLowerCase().regex(UUID, { error: 'id: UUID биш' });
const ids = (max: number) =>
  z
    .array(Uuid)
    .max(max, { error: `жагсаалтад ${String(max)}-аас ихгүй` })
    .transform((a) => [...new Set(a)].sort());

const Condition = z.discriminatedUnion(
  'type',
  [
    z.strictObject({ type: z.literal('speed'), over_kmh: z.number().int().min(1).max(300) }),
    z
      .strictObject({
        type: z.literal('geofence'),
        state: z.enum(['inside', 'outside']),
        geofence_ids: ids(500).default([]),
        geofence_group_ids: ids(50).default([]),
      })
      .refine((c) => c.geofence_ids.length + c.geofence_group_ids.length > 0, { error: 'геозон эсвэл бүлэг сонгоно уу' }),
    z.strictObject({ type: z.literal('stopped') }),
    z.strictObject({ type: z.literal('ignition'), on: z.boolean() }),
    z.strictObject({ type: z.literal('moving') }),
    z.strictObject({ type: z.literal('towing') }),
    z.strictObject({ type: z.literal('power_cut') }),
    z.strictObject({ type: z.literal('sos') }),
    z.strictObject({ type: z.literal('gps_lost') }),
    z.strictObject({
      type: z.literal('sensor'),
      name: z.string().trim().min(1, { error: 'name: мэдрэгч сонгоно уу' }).max(60, { error: 'name: 60 тэмдэгтээс ихгүй' }),
      op: z.enum(['above', 'below'], { error: 'op: above эсвэл below' }),
      value: z.number({ error: 'value: тоо' }).min(-1e12, { error: 'value: хэт бага' }).max(1e12, { error: 'value: хэт их' }),
    }),
    z.strictObject({
      type: z.literal('offline'),
      moving_min: z.number().int().min(5).max(1440),
      stopped_min: z.number().int().min(5).max(10_080),
    }),
  ],
  { error: 'conditions: нөхцөлийн төрөл буруу' },
);
// Мэдрэгч: «−18-аас их эсвэл −25-аас бага» гэж хоёр тийш, эсвэл өөр мэдрэгчээр давтаж болно.
const conditionKey = (c: z.infer<typeof Condition>): string => (c.type === 'sensor' ? `sensor:${c.op}:${c.name.toLowerCase()}` : c.type);
const Conditions = z
  .array(Condition)
  .min(1, { error: 'conditions: дор хаяж нэг нөхцөл' })
  .max(5)
  .refine((a) => new Set(a.map(conditionKey)).size === a.length, { error: 'conditions: нэг төрлийн нөхцөл давхардсан' });

const Time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, { error: 'schedule: цаг HH:MM' });
const Window = z.strictObject({
  days: z
    .array(z.number().int().min(1).max(7))
    .min(1, { error: 'schedule: өдөр сонгоно уу' })
    .transform((a) => [...new Set(a)].sort((x, y) => x - y)),
  from: Time,
  to: Time,
});

const Scope = z
  .strictObject({ all: z.boolean(), unit_ids: ids(1000).default([]), group_ids: ids(100).default([]) })
  .refine((s) => s.all === (s.unit_ids.length + s.group_ids.length === 0), {
    error: 'scope: бүх машин эсвэл дор хаяж нэг машин, бүлэг',
  });

/** SOS, тэжээл тасрахыг хүлээлгэхгүй, давтагдсаныг нь ч нуухгүй (ADR-0019 §3); холболт — өөрийн хугацаатай, таймераар. */
export function ruleProblem(r: {
  conditions: { type: string }[];
  schedule: unknown;
  min_duration_s: number;
  cooldown_s: number;
}): string | null {
  const has = (...types: string[]): boolean => r.conditions.some((c) => types.includes(c.type));
  if (has('offline')) {
    if (r.conditions.length > 1) return 'conditions: «Холболт тасрах» нөхцөлийг бусадтай хослуулахгүй';
    if (r.schedule !== null) return 'schedule: «Холболт тасрах» дүрэмд цагийн хуваарь хэрэглэхгүй';
    if (r.min_duration_s !== 0) return 'min_duration_s: «Холболт тасрах» дүрэмд 0 байна';
  }
  if (has('sos', 'power_cut') && r.min_duration_s + r.cooldown_s !== 0) {
    return 'min_duration_s, cooldown_s: SOS, тэжээл тасрах дүрэмд 0 байна';
  }
  return null;
}

/** Туршихад ч, хадгалахад ч хэрэгтэй хэсэг. */
const LOGIC = {
  match: z.enum(['all', 'any']),
  conditions: Conditions,
  scope: Scope,
  schedule: z.array(Window).min(1).max(7).nullable(),
  min_duration_s: z.number().int().min(0).max(86_400),
  cooldown_s: z.number().int().min(0).max(86_400),
};
/** Текстэд орлуулах хувьсагч: schemas/alert-rules/message-variables.json, санд `app.render_alert_message()`. */
export const MESSAGE_VARIABLES = ['unit', 'plate', 'rule', 'time', 'speed', 'duration', 'place', 'sensor'] as const;
const VARIABLE = new RegExp(`\\{(?:${MESSAGE_VARIABLES.join('|')})\\}`, 'g');
const Template = z
  .string()
  .trim()
  .min(1, { error: 'message: хоосон бол null' })
  .max(300, { error: 'message: 300 тэмдэгтээс ихгүй' })
  .refine((s) => !/\p{Cc}/u.test(s), { error: 'message: нэг мөр байна' })
  .refine((s) => !/[{}]/.test(s.replace(VARIABLE, '')), {
    error: `message: танихгүй хувьсагч. Зөвхөн ${MESSAGE_VARIABLES.map((v) => `{${v}}`).join(', ')}`,
  });
/** Анхааруулга ирэхэд хийх алхмууд. Алхмыг текстээр нь тэмдэглэдэг тул давхардахгүй. */
export const Step = z
  .string()
  .trim()
  .min(1, { error: 'steps: хоосон алхам байна' })
  .max(200, { error: 'steps: нэг алхам 200 тэмдэгтээс ихгүй' })
  .refine((s) => !/\p{Cc}/u.test(s), { error: 'steps: алхам нэг мөр байна' });
const Steps = z
  .array(Step)
  .max(10, { error: 'steps: 10-аас олон алхам болохгүй' })
  .refine((a) => new Set(a).size === a.length, { error: 'steps: ижил алхам давхардсан' });
const META = {
  name: z.string().trim().min(1, { error: 'name: хоосон байж болохгүй' }).max(200),
  severity: z.enum(['info', 'warning', 'critical']),
  enabled: z.boolean(),
  /** Мэдэгдлийн өөрийн текст; null — ердийн текст. */
  message: Template.nullable(),
  steps: Steps,
};

export const PreviewBody = z.strictObject(LOGIC);
export const CreateBody = z.strictObject({ ...META, enabled: META.enabled.default(true), message: META.message.default(null), steps: META.steps.default([]), ...LOGIC });
export const UpdateBody = z
  .strictObject({ ...META, ...LOGIC })
  .partial()
  .extend({ version: z.number().int().positive() })
  .refine((b) => Object.keys(b).length > 1, { error: 'өөрчлөх талбар алга' });

export type RuleInput = z.infer<typeof CreateBody>;
export type RuleLogic = z.infer<typeof PreviewBody>;
