// Бүртгэлийн мөрийг хүний хэлээр. Танихгүй төрөл, талбар, утга (шинэ хувилбарын API) түүхийгээрээ гарна, унахгүй.
import { t } from '@/i18n/t';
import { CONDITION_LABEL, SEVERITY_LABEL } from '@/alerts/rule-form';
import { SCOPE_LABEL } from '@/api-keys/api-keys-api';
import { type Item, ITEM_LABEL } from '@/billing/module-text';
import { COMMAND_LABEL } from '@/commands/commands-api';
import { KIND_LABEL } from '@/geofences/geofence-api';
import { WEBHOOK_EVENT_LABEL } from '@/notifications/delivery-text';
import { dateTime } from '@/reports/report-format';
import { KIND_LABEL as SENSOR_KIND_LABEL } from '@/sensors/sensor-api';
import { DOCUMENT_KIND } from '@/units/documents-api';
import { FIELD_TYPE_LABEL } from '@/units/unit-fields-api';
import { UNIT_TYPES } from '@/units/unit-form';
import { FUEL_LABEL } from '@/units/units-list';
import { UNIT_COLORS } from '@/ui/unit-visuals';
import { PERMISSION_GROUPS } from '@/users/users-api';
import type { AuditChange, AuditEntry } from './audit-api';

export const OBJECT_LABEL: Record<string, string> = {
  tenant: t('Байгууллага'),
  user: t('Хэрэглэгч#нэг'),
  role: t('Үүрэг#нэг'),
  unit: t('Машин'),
  unit_group: t('Машины бүлэг#нэг'),
  unit_field: t('Машины нэмэлт талбар#нэг'),
  unit_sensor: t('Мэдрэгч'),
  unit_template: t('Тохиргооны загвар#нэг'),
  unit_document: t('Машины баримт'),
  maintenance_plan: t('Засвар үйлчилгээ'),
  maintenance_record: t('Хийсэн засвар'),
  device: t('Төхөөрөмж#нэг'),
  device_command: t('Төхөөрөмжийн команд'),
  installation_job: t('Суурилуулалт#нэг'),
  driver: t('Жолооч#нэг'),
  driver_field: t('Жолоочийн нэмэлт талбар#нэг'),
  place: t('Цэг#нэг'),
  place_field: t('Цэгийн нэмэлт талбар#нэг'),
  geofence: t('Геозон#нэг'),
  geofence_group: t('Геозоны бүлэг'),
  alert_rule: t('Анхааруулгын дүрэм#нэг'),
  report_template: t('Тайлангийн загвар'),
  report_schedule: t('Тайлангийн хуваарь'),
  report: t('Тайлан#нэг'),
  unit_messages: t('Мессежийн түүх'),
  data_export: t('Өгөгдлийн багц'),
  support_view: t('Дэмжлэгийн харалт'),
  route: t('Маршрут#нэг'),
  share_link: t('Байршил хуваалцах холбоос'),
  api_key: t('API түлхүүр#нэг'),
  webhook: 'Webhook',
  module: t('Модуль'),
  module_request: t('Модулийн хүсэлт'),
};
const ACTION: Record<string, string> = {
  create: t('нэмсэн'),
  update: t('өөрчилсөн'),
  delete: t('устгасан'),
  restore: t('сэргээсэн'),
  export: t('татсан'),
};
const ACTION_OF: Record<string, Record<string, string>> = {
  device: { create: t('холбосон'), delete: t('салгасан') },
  device_command: { create: t('илгээсэн'), update: t('цуцалсан') },
  user: { create: t('урьсан') },
  module: { create: t('асаасан'), delete: t('унтраасан') },
  module_request: { create: t('илгээсэн'), update: t('шийдсэн') },
  share_link: { create: t('үүсгэсэн'), delete: t('цуцалсан') },
  api_key: { delete: t('хүчингүй болгосон') },
  data_export: { create: t('бэлдүүлсэн') },
  support_view: { create: t('хэрэглэгчээр нэвтэрч харсан') },
};
/** Архив = устгасан төлөв + `archived_at`; архиваас бүр мөсөн устгахад зөвхөн `archived_at` арилна. */
const ARCHIVED = 'archived_at';
export const actionText = (e: AuditEntry): string => {
  const a = e.object.type === 'unit' ? e.changes.find((c) => c.field === ARCHIVED) : undefined;
  if (a?.new !== undefined) return t('архивласан');
  if (a && e.action === 'update') return t('устгасан');
  return plainAction(e);
};
const plainAction = (e: AuditEntry): string => ACTION_OF[e.object.type]?.[e.action] ?? ACTION[e.action] ?? e.action;

const ACTOR: Record<string, string> = {
  support: t('Nomada дэмжлэг'),
  system: t('Систем'),
  installer: t('Суурилуулагч'),
  api_key: t('API түлхүүр#нэг'),
};
export const ACTOR_KINDS = ['installer', 'api_key', 'support', 'system'].map((k) => [k, ACTOR[k] ?? k] as const);
export function actorText(a: AuditEntry['actor']): string {
  const kind = ACTOR[a.kind];
  if (!a.name) return kind ?? t('Тодорхойгүй');
  return a.kind === 'user' || !kind ? a.name : `${a.name} (${kind})`;
}

const FIELD: Record<string, string> = {
  name: t('Нэр'),
  display_name: t('Нэр'),
  label: t('Нэр'),
  status: t('Төлөв'),
  enabled_at: t('Асаасан'),
  ends_on: t('Дуусах өдөр'),
  action: t('Хүсэлт#нэг'),
  decision_note: t('Шалтгаан'),
  reason: t('Шалтгаан'),
  unit_limit: t('Машины тооны хязгаар'),
  timezone: t('Цагийн бүс'),
  mfa_everyone: t('Хоёр шатлалт бүх ажилтанд'),
  mfa_reset: t('Баталгаажуулах аппыг салгасан шалтгаан'),
  email: t('И-мэйл'),
  role_id: t('Үүрэг#нэг'),
  unit_access: t('Харах машин'),
  morning_brief: t('Өглөөний товч мэдээ'),
  permissions: t('Эрх'),
  groups: t('Машины бүлэг'),
  signed_out: t('Нэвтэрсэн төхөөрөмж'),
  units: t('Машин#олон'),
  choice_units: t('Аппаас сонгох машин'),
  geofences: t('Геозон'),
  geofence_groups: t('Геозоны бүлэг'),
  recipients: t('Хүлээн авагч#олон'),
  orders: t('Захиалга'),
  plate_number: t('Улсын дугаар'),
  vin: t('Арлын дугаар'),
  type: t('Төрөл'),
  external_id: t('Гадаад код'),
  icon: t('Дүрс'),
  color: t('Өнгө'),
  ignition_sensor: t('Асаалтын мэдрэгч'),
  make: t('Үйлдвэрлэгч'),
  model: t('Загвар'),
  year: t('Он'),
  fuel_type: t('Түлш'),
  capacity_kg: t('Даац, кг'),
  stop_min_minutes: t('Зогсолтын доод хугацаа, мин'),
  stop_speed_kmh: t('Хөдөлгөөнгүй гэж үзэх хурд, км/ц'),
  tags: t('Шошго'),
  parent_id: t('Дээд бүлэг'),
  group_id: t('Бүлэг'),
  options: t('Сонголт'),
  device_identifier: 'IMEI',
  unit_id: t('Машин'),
  protocol: t('Протокол'),
  sim_operator: t('SIM оператор'),
  sim_phone: t('SIM дугаар'),
  sim_iccid: 'SIM ICCID',
  command: t('Команд#нэг'),
  installer_name: t('Суурилуулагч'),
  note: t('Тэмдэглэл'),
  new_unit_limit: t('Шинээр нэмж болох машин'),
  new_unit_group_id: t('Шинэ машины бүлэг'),
  expires_at: t('Дуусах хугацаа'),
  title: t('Нэр'),
  issued_on: t('Олгосон'),
  expires_on: t('Дуусах өдөр'),
  issuer: t('Олгосон байгууллага'),
  licence_classes: t('Үнэмлэхийн ангилал'),
  licence_expires_on: t('Үнэмлэх дуусах#огноо'),
  licence_number: t('Үнэмлэхийн дугаар'),
  phone: t('Утас'),
  photo_id: t('Зураг'),
  app_login: t('Аппын нэвтрэлт'),
  address: t('Хаяг'),
  description: t('Тайлбар'),
  radius_m: t('Радиус, м'),
  width_m: t('Өргөн, м'),
  location: t('Байршил'),
  geometry: t('Хэлбэр, байршил'),
  kind: t('Төрөл'),
  severity: t('Түвшин'),
  enabled: t('Асаалттай#талбар'),
  match: t('Нөхцөл биелэх'),
  conditions: t('Нөхцөл'),
  schedule: t('Ажиллах цаг'),
  message: t('Мэдэгдлийн текст'),
  steps: t('Арга хэмжээний жагсаалт'),
  min_duration_s: t('Үргэлжлэх хугацаа, сек'),
  cooldown_s: t('Дахин мэдэгдэх зай, сек'),
  all_units: t('Бүх машинд'),
  scopes: t('Эрх'),
  allowed_ips: t('Зөвшөөрсөн IP'),
  renewed_at: t('Түлхүүр'),
  events: t('Үйл явдал#олон'),
  min_severity: t('Доод түвшин'),
  include_location: t('Байршил илгээх'),
  url: t('Хаяг'),
  secret_encrypted: t('Нууц түлхүүр'),
  format: t('Файл#нэг'),
  period: t('Хугацаа'),
  tables: t('Хүснэгт'),
  scope: t('Хамрах машин'),
  template_id: t('Загвар#тайлан'),
  frequency: t('Давтамж'),
  weekday: t('Гараг'),
  month_day: t('Сарын өдөр'),
  hour: t('Илгээх цаг'),
  service_date: t('Огноо'),
  start_at: t('Эхлэх цаг'),
  start_name: t('Эхлэх цэг'),
  return_to_start: t('Эхэлсэн цэгтээ буцах'),
};
const MAINTENANCE = {
  every_km: t('Давтамж, км'),
  every_hours: t('Давтамж, мото цаг'),
  every_months: t('Давтамж, сар'),
  done_on: t('Хийсэн өдөр'),
  extra_km: t('Нэмж тооцох гүйлт, км'),
  extra_hours: t('Нэмж тооцох мото цаг'),
  cost: t('Зардал, ₮'),
};
const FIELD_OF: Record<string, Record<string, string>> = {
  report: { table: t('Хүснэгт#нэг'), units_total: t('Машины тоо') },
  unit_sensor: {
    unit: t('Хэмжих нэгж'),
    sources: t('Өгөгдлийн эх'),
    only_ignition_on: t('Асаалттай үеийн утгыг л авах'),
    calibrations: t('Тохируулга'),
    show: t('Самбарт харуулах'),
  },
  report_template: { options: t('Тохиргоо') },
  unit_template: { content: t('Агуулга') },
  device: { model: t('Төхөөрөмжийн загвар') },
  unit_document: { title: t('Баримтын нэр'), number: t('Дугаар') },
  maintenance_plan: MAINTENANCE,
  maintenance_record: MAINTENANCE,
};
export const fieldText = (type: string, field: string): string =>
  field.startsWith('custom_fields.') ? field.slice(14) : (FIELD_OF[type]?.[field] ?? FIELD[field] ?? field);

const STATUS: Record<string, string> = {
  active: t('Идэвхтэй#хэрэглэгч'),
  disabled: t('Идэвхгүй'),
  inactive: t('Идэвхгүй'),
  suspended: t('Түр зогссон'),
  soft_blocked: t('Хязгаарласан'),
  deleted: t('Устгасан'),
  open: t('Нээлттэй#ажил'),
  done: t('Дууссан#ажил'),
  cancelled: t('Цуцалсан#төлөв'),
  queued: t('Хүлээгдэж байна'),
  pending: t('Хүлээгдэж байна'),
  approved: t('Баталсан'),
  rejected: t('Татгалзсан'),
  withdrawn: t('Буцаасан'),
};
const VALUES: Record<string, Record<string, string>> = {
  status: STATUS,
  action: { enable: t('Асаах#модуль'), cancel: t('Цуцлах#модуль') },
  unit_access: { all: t('Бүх машин'), groups: t('Зөвхөн олгосон бүлэг') },
  ignition_sensor: { connected: t('Холбосон'), none: t('Холбоогүй') },
  fuel_type: FUEL_LABEL,
  color: Object.fromEntries(UNIT_COLORS.map((c) => [c.key, c.label])),
  severity: SEVERITY_LABEL,
  min_severity: SEVERITY_LABEL,
  format: { xlsx: 'Excel', pdf: 'PDF', csv: 'CSV' },
  match: { all: t('Бүгд'), any: t('Аль нэг') },
  kind: { ...KIND_LABEL, ...DOCUMENT_KIND },
  command: COMMAND_LABEL,
  scopes: SCOPE_LABEL,
  events: WEBHOOK_EVENT_LABEL,
  frequency: { daily: t('Өдөр бүр'), weekly: t('Долоо хоног бүр'), monthly: t('Сар бүр') },
  permissions: Object.fromEntries(PERMISSION_GROUPS.flatMap((g) => g.items.map((i) => [i.id, i.label]))),
  weekday: { 1: t('Даваа'), 2: t('Мягмар'), 3: t('Лхагва'), 4: t('Пүрэв'), 5: t('Баасан'), 6: t('Бямба'), 7: t('Ням') },
};
const TYPES: Record<string, string> = Object.fromEntries(UNIT_TYPES);
const TIMES = new Set(['expires_at', 'start_at', 'enabled_at', 'from_at', 'to_at']);
/** Утга нь дотоод код: хүнд хэлэх зүйлгүй тул зөвхөн өөрчлөгдсөнийг нь хэлнэ. */
const CODES = new Set(['icon', 'schedule', 'period', 'tables', 'scope', 'sources', 'calibrations']);

/** Модулийн нэр нь дотоод түлхүүр. */
export const objectName = (o: AuditEntry['object']): string | null =>
  (o.type === 'module' || o.type === 'module_request') && o.name && o.name in ITEM_LABEL
    ? ITEM_LABEL[o.name as Item]
    : o.name;

/** `null` — утгыг харуулах боломжгүй. */
function valueText(type: string, field: string, v: unknown, tz: string): string | null {
  if (v === undefined || v === null || v === '') return t('хоосон');
  if (typeof v === 'boolean') return v ? t('Тийм') : t('Үгүй');
  if (Array.isArray(v)) {
    const items = v.map((x: unknown) =>
      field === 'conditions' && typeof x === 'object' && x !== null && 'type' in x
        ? ((CONDITION_LABEL as Record<string, string>)[String(x.type)] ?? String(x.type))
        : valueText(type, field, x, tz),
    );
    return items.includes(null) ? null : items.join(', ');
  }
  if (typeof v === 'object') {
    if (!('id' in v) || !('name' in v || Object.keys(v).length === 1)) return null;
    return 'name' in v && typeof v.name === 'string' ? v.name : t('Устсан');
  }
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const s = String(v);
  if (TIMES.has(field)) return Number.isNaN(Date.parse(s)) ? s : dateTime(Date.parse(s), tz).slice(0, 16);
  if (field === 'hour') return `${s.padStart(2, '0')}:00`;
  if (field === 'type') return (type.endsWith('_field') ? (FIELD_TYPE_LABEL as Record<string, string>) : TYPES)[s] ?? s;
  if (type === 'unit_sensor' && field === 'kind') return (SENSOR_KIND_LABEL as Record<string, string>)[s] ?? s;
  return VALUES[field]?.[s] ?? s;
}

export interface Line {
  label: string;
  /** Өмнөх → дараах; `from` null бол шинээр тавьсан. */
  value?: { from: string | null; to: string };
  added?: string;
  removed?: string;
}
const names = (field: string, xs: AuditChange['added'], count = 0): string | undefined => {
  if (!xs || xs.length === 0) return undefined;
  const text = xs.map(
    (x) => VALUES[field]?.[x.id] ?? (field === 'orders' ? `№${x.name ?? '?'}` : (x.name ?? t('Устсан'))),
  );
  return text.join(', ') + (count > xs.length ? t(' ба өөр {0}', String(count - xs.length)) : '');
};
export function changeLine(e: AuditEntry, c: AuditChange, tz: string): Line {
  const label = fieldText(e.object.type, c.field);
  if (c.added ?? c.removed) {
    const added = names(c.field, c.added, c.added_count);
    const removed = names(c.field, c.removed, c.removed_count);
    return { label, ...(added ? { added } : {}), ...(removed ? { removed } : {}) };
  }
  if ((c.old === undefined && c.new === undefined) || CODES.has(c.field)) return { label };
  // Устгасан объектын сүүлийн утга.
  if (e.action === 'delete' && c.new === undefined) {
    const last = valueText(e.object.type, c.field, c.old, tz);
    return last === null ? { label } : { label, value: { from: null, to: last } };
  }
  const from =
    c.old === undefined && (e.action === 'create' || e.action === 'export')
      ? null
      : valueText(e.object.type, c.field, c.old, tz);
  const to = valueText(e.object.type, c.field, c.new, tz);
  if (to === null || (from === null && c.old !== undefined) || from === to) return { label };
  return { label, value: { from, to } };
}
/** Татсан файл: сан талбарын дарааллыг хадгалдаггүй, хугацаа нэг мөр. */
function exportLines(e: AuditEntry, tz: string): Line[] {
  const get = (f: string) => e.changes.find((c) => c.field === f);
  const value = (f: string) => valueText(e.object.type, f, get(f)?.new, tz);
  const row = (f: string): Line[] => {
    const c = get(f);
    return c ? [changeLine(e, c, tz)] : [];
  };
  const [from, to] = get('from_date') ? ['from_date', 'to_date'] : ['from_at', 'to_at'];
  const period = `${value(from) ?? ''} – ${value(to) ?? ''}`;
  return [
    ...row('format'),
    ...row('table'),
    ...(get(from) && get(to) ? [{ label: t('Хугацаа'), value: { from: null, to: period } }] : []),
    ...row('units_total'),
  ];
}
/** Гарчигт байгаа нэрийг давтахгүй. */
export function lines(e: AuditEntry, tz: string): Line[] {
  if (e.action === 'export') return exportLines(e, tz);
  const title = new Set(['name', 'display_name', 'label', 'installer_name', 'device_identifier']);
  return e.changes
    .filter(
      (c) => !(c.field === ARCHIVED || (c.field === 'status' && e.object.type === 'unit' && e.action !== 'update')),
    )
    .filter((c) => e.action === 'update' || e.action === 'restore' || !title.has(c.field))
    .map((c) => changeLine(e, c, tz));
}

/** Хуудас ачаалах бүрт өдөр нь хуваагдахгүйн тулд бүтэн жагсаалтаас өдрөөр бүлэглэнэ. */
export function byDay(
  entries: readonly AuditEntry[],
  tz: string,
): { day: string; entries: { e: AuditEntry; time: string }[] }[] {
  const out: { day: string; entries: { e: AuditEntry; time: string }[] }[] = [];
  for (const e of entries) {
    const text = dateTime(Date.parse(e.at), tz);
    const day = text.slice(0, 10);
    const row = { e, time: text.slice(11, 16) };
    const last = out.at(-1);
    if (last?.day === day) last.entries.push(row);
    else out.push({ day, entries: [row] });
  }
  return out;
}
export function dayTitle(day: string, tz: string, now: number): string {
  if (day === dateTime(now, tz).slice(0, 10)) return t('Өнөөдөр');
  if (day === dateTime(now - 86_400_000, tz).slice(0, 10)) return t('Өчигдөр');
  return day;
}
