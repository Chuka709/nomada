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
  tenant: 'Байгууллага',
  user: 'Хэрэглэгч',
  role: 'Үүрэг',
  unit: 'Машин',
  unit_group: 'Машины бүлэг',
  unit_field: 'Машины нэмэлт талбар',
  unit_sensor: 'Мэдрэгч',
  unit_template: 'Тохиргооны загвар',
  unit_document: 'Машины баримт',
  device: 'Төхөөрөмж',
  device_command: 'Төхөөрөмжийн команд',
  installation_job: 'Суурилуулалт',
  driver: 'Жолооч',
  driver_field: 'Жолоочийн нэмэлт талбар',
  place: 'Цэг',
  place_field: 'Цэгийн нэмэлт талбар',
  geofence: 'Геозон',
  geofence_group: 'Геозоны бүлэг',
  alert_rule: 'Анхааруулгын дүрэм',
  report_template: 'Тайлангийн загвар',
  report_schedule: 'Тайлангийн хуваарь',
  report: 'Тайлан',
  unit_messages: 'Мессежийн түүх',
  data_export: 'Өгөгдлийн багц',
  support_view: 'Дэмжлэгийн харалт',
  route: 'Маршрут',
  api_key: 'API түлхүүр',
  webhook: 'Webhook',
  module: 'Модуль',
  module_request: 'Модулийн хүсэлт',
};
const ACTION: Record<string, string> = {
  create: 'нэмсэн',
  update: 'өөрчилсөн',
  delete: 'устгасан',
  restore: 'сэргээсэн',
  export: 'татсан',
};
const ACTION_OF: Record<string, Record<string, string>> = {
  device: { create: 'холбосон', delete: 'салгасан' },
  device_command: { create: 'илгээсэн', update: 'цуцалсан' },
  user: { create: 'урьсан' },
  module: { create: 'асаасан', delete: 'унтраасан' },
  module_request: { create: 'илгээсэн', update: 'шийдсэн' },
  api_key: { delete: 'хүчингүй болгосон' },
  data_export: { create: 'бэлдүүлсэн' },
  support_view: { create: 'хэрэглэгчээр нэвтэрч харсан' },
};
/** Архив = устгасан төлөв + `archived_at`; архиваас бүр мөсөн устгахад зөвхөн `archived_at` арилна. */
const ARCHIVED = 'archived_at';
export const actionText = (e: AuditEntry): string => {
  const a = e.object.type === 'unit' ? e.changes.find((c) => c.field === ARCHIVED) : undefined;
  if (a?.new !== undefined) return 'архивласан';
  if (a && e.action === 'update') return 'устгасан';
  return plainAction(e);
};
const plainAction = (e: AuditEntry): string => ACTION_OF[e.object.type]?.[e.action] ?? ACTION[e.action] ?? e.action;

const ACTOR: Record<string, string> = {
  support: 'Nomada дэмжлэг',
  system: 'Систем',
  installer: 'Суурилуулагч',
  api_key: 'API түлхүүр',
};
export const ACTOR_KINDS = ['installer', 'api_key', 'support', 'system'].map((k) => [k, ACTOR[k] ?? k] as const);
export function actorText(a: AuditEntry['actor']): string {
  const kind = ACTOR[a.kind];
  if (!a.name) return kind ?? 'Тодорхойгүй';
  return a.kind === 'user' || !kind ? a.name : `${a.name} (${kind})`;
}

const FIELD: Record<string, string> = {
  name: 'Нэр',
  display_name: 'Нэр',
  label: 'Нэр',
  status: 'Төлөв',
  enabled_at: 'Асаасан',
  ends_on: 'Дуусах өдөр',
  action: 'Хүсэлт',
  decision_note: 'Шалтгаан',
  reason: 'Шалтгаан',
  unit_limit: 'Машины тооны хязгаар',
  timezone: 'Цагийн бүс',
  email: 'И-мэйл',
  role_id: 'Үүрэг',
  unit_access: 'Харах машин',
  permissions: 'Эрх',
  groups: 'Машины бүлэг',
  signed_out: 'Нэвтэрсэн төхөөрөмж',
  units: 'Машин',
  choice_units: 'Аппаас сонгох машин',
  geofences: 'Геозон',
  geofence_groups: 'Геозоны бүлэг',
  recipients: 'Хүлээн авагч',
  orders: 'Захиалга',
  plate_number: 'Улсын дугаар',
  vin: 'Арлын дугаар',
  type: 'Төрөл',
  external_id: 'Гадаад код',
  icon: 'Дүрс',
  color: 'Өнгө',
  ignition_sensor: 'Асаалтын мэдрэгч',
  make: 'Үйлдвэрлэгч',
  model: 'Загвар',
  year: 'Он',
  fuel_type: 'Түлш',
  capacity_kg: 'Даац, кг',
  stop_min_minutes: 'Зогсолтын доод хугацаа, мин',
  stop_speed_kmh: 'Хөдөлгөөнгүй гэж үзэх хурд, км/ц',
  parent_id: 'Дээд бүлэг',
  group_id: 'Бүлэг',
  options: 'Сонголт',
  device_identifier: 'IMEI',
  unit_id: 'Машин',
  protocol: 'Протокол',
  sim_operator: 'SIM оператор',
  sim_phone: 'SIM дугаар',
  sim_iccid: 'SIM ICCID',
  command: 'Команд',
  installer_name: 'Суурилуулагч',
  note: 'Тэмдэглэл',
  new_unit_limit: 'Шинээр нэмж болох машин',
  new_unit_group_id: 'Шинэ машины бүлэг',
  expires_at: 'Дуусах хугацаа',
  issued_on: 'Олгосон',
  expires_on: 'Дуусах өдөр',
  issuer: 'Олгосон байгууллага',
  licence_classes: 'Үнэмлэхийн ангилал',
  licence_expires_on: 'Үнэмлэх дуусах',
  licence_number: 'Үнэмлэхийн дугаар',
  phone: 'Утас',
  photo_id: 'Зураг',
  app_login: 'Аппын нэвтрэлт',
  address: 'Хаяг',
  description: 'Тайлбар',
  radius_m: 'Радиус, м',
  width_m: 'Өргөн, м',
  location: 'Байршил',
  geometry: 'Хэлбэр, байршил',
  kind: 'Төрөл',
  severity: 'Түвшин',
  enabled: 'Асаалттай',
  match: 'Нөхцөл биелэх',
  conditions: 'Нөхцөл',
  schedule: 'Ажиллах цаг',
  message: 'Мэдэгдлийн текст',
  min_duration_s: 'Үргэлжлэх хугацаа, сек',
  cooldown_s: 'Дахин мэдэгдэх зай, сек',
  all_units: 'Бүх машинд',
  scopes: 'Эрх',
  allowed_ips: 'Зөвшөөрсөн IP',
  renewed_at: 'Түлхүүр',
  events: 'Үйл явдал',
  min_severity: 'Доод түвшин',
  include_location: 'Байршил илгээх',
  url: 'Хаяг',
  secret_encrypted: 'Нууц түлхүүр',
  format: 'Файл',
  period: 'Хугацаа',
  tables: 'Хүснэгт',
  scope: 'Хамрах машин',
  template_id: 'Загвар',
  frequency: 'Давтамж',
  weekday: 'Гараг',
  month_day: 'Сарын өдөр',
  hour: 'Илгээх цаг',
  service_date: 'Огноо',
  start_at: 'Эхлэх цаг',
  start_name: 'Эхлэх цэг',
  return_to_start: 'Эхэлсэн цэгтээ буцах',
};
const FIELD_OF: Record<string, Record<string, string>> = {
  report: { table: 'Хүснэгт', units_total: 'Машины тоо' },
  unit_sensor: {
    unit: 'Хэмжих нэгж',
    sources: 'Өгөгдлийн эх',
    only_ignition_on: 'Асаалттай үеийн утгыг л авах',
    calibrations: 'Тохируулга',
    show: 'Самбарт харуулах',
  },
  report_template: { options: 'Тохиргоо' },
  unit_template: { content: 'Агуулга' },
  device: { model: 'Төхөөрөмжийн загвар' },
  unit_document: { title: 'Баримтын нэр', number: 'Дугаар' },
};
export const fieldText = (type: string, field: string): string =>
  field.startsWith('custom_fields.') ? field.slice(14) : (FIELD_OF[type]?.[field] ?? FIELD[field] ?? field);

const STATUS: Record<string, string> = {
  active: 'Идэвхтэй',
  disabled: 'Идэвхгүй',
  inactive: 'Идэвхгүй',
  suspended: 'Түр зогссон',
  soft_blocked: 'Хязгаарласан',
  deleted: 'Устгасан',
  open: 'Нээлттэй',
  done: 'Дууссан',
  cancelled: 'Цуцалсан',
  queued: 'Хүлээгдэж байна',
  pending: 'Хүлээгдэж байна',
  approved: 'Баталсан',
  rejected: 'Татгалзсан',
  withdrawn: 'Буцаасан',
};
const VALUES: Record<string, Record<string, string>> = {
  status: STATUS,
  action: { enable: 'Асаах', cancel: 'Цуцлах' },
  unit_access: { all: 'Бүх машин', groups: 'Зөвхөн олгосон бүлэг' },
  ignition_sensor: { connected: 'Холбосон', none: 'Холбоогүй' },
  fuel_type: FUEL_LABEL,
  color: Object.fromEntries(UNIT_COLORS.map((c) => [c.key, c.label])),
  severity: SEVERITY_LABEL,
  min_severity: SEVERITY_LABEL,
  format: { xlsx: 'Excel', pdf: 'PDF', csv: 'CSV' },
  match: { all: 'Бүгд', any: 'Аль нэг' },
  kind: { ...KIND_LABEL, ...DOCUMENT_KIND },
  command: COMMAND_LABEL,
  scopes: SCOPE_LABEL,
  events: WEBHOOK_EVENT_LABEL,
  frequency: { daily: 'Өдөр бүр', weekly: 'Долоо хоног бүр', monthly: 'Сар бүр' },
  permissions: Object.fromEntries(PERMISSION_GROUPS.flatMap((g) => g.items.map((i) => [i.id, i.label]))),
  weekday: { 1: 'Даваа', 2: 'Мягмар', 3: 'Лхагва', 4: 'Пүрэв', 5: 'Баасан', 6: 'Бямба', 7: 'Ням' },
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
  if (v === undefined || v === null || v === '') return 'хоосон';
  if (typeof v === 'boolean') return v ? 'Тийм' : 'Үгүй';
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
    return 'name' in v && typeof v.name === 'string' ? v.name : 'Устсан';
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
    (x) => VALUES[field]?.[x.id] ?? (field === 'orders' ? `№${x.name ?? '?'}` : (x.name ?? 'Устсан')),
  );
  return text.join(', ') + (count > xs.length ? ` ба өөр ${String(count - xs.length)}` : '');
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
    ...(get(from) && get(to) ? [{ label: 'Хугацаа', value: { from: null, to: period } }] : []),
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
