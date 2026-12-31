// Дүрмийн маягтын төлөв, загвар, шалгалт, товч тайлбар (UI-гүй, тестлэгдэнэ).
import { localeTag, t as tr } from '@/i18n/t';
import { distance, fromKmh, localUnit, speedUnit } from '@/ui/units';
import type { AlertRule, Condition, Preview, RuleInput, RuleSensor, RuleLogic, Severity, Window } from './rules-api';

export const SEVERITY_LABEL: Record<Severity, string> = {
  info: tr('Мэдээлэл#түвшин'),
  warning: tr('Анхааруулга#түвшин'),
  critical: tr('Ноцтой'),
};
export const CONDITION_LABEL: Record<Condition['type'], string> = {
  speed: tr('Хурд хэтэрсэн'),
  geofence: tr('Геозон#нэг'),
  stopped: tr('Зогссон'),
  ignition: tr('Асаалт'),
  moving: tr('Хөдөлгөөн'),
  towing: tr('Чирэх'),
  power_cut: tr('Тэжээл тасрах'),
  sos: tr('SOS товч'),
  gps_lost: tr('GPS дохио алдах'),
  offline: tr('Холболт тасрах'),
  sensor: tr('Мэдрэгч'),
};
export const DAY_LABEL = [tr('Да'), tr('Мя'), tr('Лх'), tr('Пү'), tr('Ба'), tr('Бя'), tr('Ня')] as const;

export const newCondition = (type: Condition['type']): Condition => {
  switch (type) {
    case 'speed':
      return { type, over_kmh: 80 };
    case 'geofence':
      return { type, state: 'inside', geofence_ids: [], geofence_group_ids: [] };
    case 'stopped':
    case 'moving':
    case 'towing':
    case 'power_cut':
    case 'sos':
    case 'gps_lost':
      return { type };
    case 'ignition':
      return { type, on: true };
    case 'offline':
      return { type, moving_min: 10, stopped_min: 24 * 60 };
    case 'sensor':
      return { type, name: '', op: 'below', value: NaN };
  }
};

/** Шууд мэдэгдэх нөхцөл: хүлээлгэхгүй, давтагдсаныг нь ч нуухгүй. */
export const isUrgent = (cs: readonly Condition[]): boolean =>
  cs.some((c) => c.type === 'sos' || c.type === 'power_cut');
/** Өөрийн хугацаатай, ганцаараа байдаг нөхцөл. */
export const isOffline = (cs: readonly Condition[]): boolean => cs.some((c) => c.type === 'offline');
const MAX_CONDITIONS = 5;
/** Нэмж болох нөхцөлүүд. Мэдрэгч давтагдаж болно: хоёр тийш хязгаар, өөр мэдрэгч. */
export function addable(cs: readonly Condition[]): Condition['type'][] {
  if (isOffline(cs) || cs.length >= MAX_CONDITIONS) return [];
  return (Object.keys(CONDITION_LABEL) as Condition['type'][]).filter(
    (t) => (t === 'sensor' || !cs.some((c) => c.type === t)) && (t !== 'offline' || cs.length === 0),
  );
}
export const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
/** «Тийм / үгүй» мэдрэгч 1 эсвэл 0 өгдөг: завсрын хязгаараар ялгана. */
export const DIGITAL_LIMIT = 0.5;

/** Нөхцөлд үйлчлэхгүй тохиргоог арилгана: сервер ийм дүрмийг хүлээж авахгүй. */
export function withConditions(r: RuleInput, conditions: Condition[]): RuleInput {
  if (isOffline(conditions)) return { ...r, conditions, min_duration_s: 0, schedule: null };
  if (isUrgent(conditions)) return { ...r, conditions, min_duration_s: 0, cooldown_s: 0 };
  return { ...r, conditions };
}

export interface Template {
  key: string;
  title: string;
  text: string;
  rule: RuleInput;
}
const base: RuleInput = {
  name: '',
  severity: 'warning',
  enabled: true,
  message: null,
  steps: [],
  match: 'all',
  conditions: [],
  scope: { all: true, unit_ids: [], group_ids: [] },
  schedule: null,
  min_duration_s: 0,
  cooldown_s: 15 * 60,
};
const zone = (state: 'inside' | 'outside'): Condition => ({
  type: 'geofence',
  state,
  geofence_ids: [],
  geofence_group_ids: [],
});
export const TEMPLATES: readonly Template[] = [
  {
    key: 'speed',
    title: tr('Хурд хэтрэх'),
    text: tr('Тогтоосон хурдаас хэтэрч, хэсэг хугацаанд үргэлжилбэл'),
    rule: { ...base, name: tr('Хурд хэтэрсэн'), conditions: [newCondition('speed')], min_duration_s: 30 },
  },
  {
    key: 'enter',
    title: tr('Геозонд орох'),
    text: tr('Агуулах, хил, хориотой бүс зэрэг газарт ороход'),
    rule: { ...base, name: tr('Геозонд орсон'), severity: 'info', conditions: [zone('inside')] },
  },
  {
    key: 'leave',
    title: tr('Геозоноос гарах'),
    text: tr('Зөвшөөрсөн бүсээс гарахад'),
    rule: { ...base, name: tr('Геозоноос гарсан'), conditions: [zone('outside')] },
  },
  {
    key: 'stop',
    title: tr('Удаан зогсох'),
    text: tr('Нэг газар тогтоосон хугацаанаас удаан зогсоход'),
    rule: { ...base, name: tr('Удаан зогссон'), conditions: [newCondition('stopped')], min_duration_s: 2 * 3600 },
  },
  {
    key: 'idle',
    title: tr('Сул зогсолт'),
    text: tr('Хөдөлгүүр асаалттай зогсож, түлш зарцуулахад'),
    rule: {
      ...base,
      name: tr('Сул зогсолт'),
      conditions: [newCondition('stopped'), { type: 'ignition', on: true }],
      min_duration_s: 10 * 60,
    },
  },
  {
    key: 'ignition',
    title: tr('Асах, унтрах'),
    text: tr('Хөдөлгүүр асах эсвэл унтрах үед'),
    rule: {
      ...base,
      name: tr('Хөдөлгүүр ассан'),
      severity: 'info',
      conditions: [newCondition('ignition')],
      cooldown_s: 0,
    },
  },
  {
    key: 'after-hours',
    title: tr('Ажлын бус цагт явах'),
    text: tr('Шөнө, амралтын өдөр машин хөдөлбөл'),
    rule: {
      ...base,
      name: tr('Ажлын бус цагт явсан'),
      conditions: [newCondition('moving')],
      min_duration_s: 60,
      schedule: [
        { days: [1, 2, 3, 4, 5], from: '20:00', to: '07:00' },
        { days: [6, 7], from: '00:00', to: '00:00' },
      ],
    },
  },
  {
    key: 'offline',
    title: tr('Холболт тасрах'),
    text: tr('Төхөөрөмжөөс мэдээлэл ирэхээ больвол'),
    rule: { ...base, name: tr('Холболт тасарсан'), conditions: [newCondition('offline')] },
  },
  {
    key: 'gps',
    title: tr('GPS дохио алдах'),
    text: tr('Төхөөрөмж холболттой ч байршлаа тогтоож чадахгүй болбол'),
    rule: { ...base, name: tr('GPS дохио алдсан'), conditions: [newCondition('gps_lost')], min_duration_s: 10 * 60 },
  },
  {
    key: 'power',
    title: tr('Тэжээл тасрах'),
    text: tr('Төхөөрөмжийг салгах, аккумуляторыг авахад'),
    rule: {
      ...base,
      name: tr('Тэжээл тасарсан'),
      severity: 'critical',
      conditions: [newCondition('power_cut')],
      cooldown_s: 0,
    },
  },
  {
    key: 'towing',
    title: tr('Чирэх, ачих'),
    text: tr('Хөдөлгүүр унтраалттай байхад машин шилжвэл'),
    rule: { ...base, name: tr('Машиныг чирсэн'), severity: 'critical', conditions: [newCondition('towing')] },
  },
  {
    key: 'sensor',
    title: tr('Мэдрэгчийн хязгаар'),
    text: tr('Хүчдэл, температур, түлш зэрэг утга хязгаараас гарахад'),
    rule: { ...base, name: tr('Мэдрэгчийн хязгаар'), conditions: [newCondition('sensor')], min_duration_s: 5 * 60 },
  },
  {
    key: 'sos',
    title: tr('SOS товч'),
    text: tr('Жолооч яаралтай тусламжийн товч дарвал'),
    rule: { ...base, name: 'SOS', severity: 'critical', conditions: [newCondition('sos')], cooldown_s: 0 },
  },
];

export const toInput = (r: AlertRule): RuleInput => ({
  name: r.name,
  severity: r.severity,
  enabled: r.enabled,
  message: r.message,
  steps: r.steps,
  match: r.match,
  conditions: r.conditions,
  scope: r.scope,
  schedule: r.schedule,
  min_duration_s: r.min_duration_s,
  cooldown_s: r.cooldown_s,
});
export const toLogic = ({ match, conditions, scope, schedule, min_duration_s, cooldown_s }: RuleInput): RuleLogic => ({
  match,
  conditions,
  scope,
  schedule,
  min_duration_s,
  cooldown_s,
});

export type Errors = Partial<
  Record<
    'name' | 'conditions' | 'speed' | 'geofence' | 'offline' | 'sensor' | 'scope' | 'schedule' | 'duration',
    string
  >
>;

export const MAX_MOVING_MIN = 1440;
export const MAX_STOPPED_MIN = 7 * 1440;
const within = (v: number, min: number, max: number): boolean => Number.isInteger(v) && v >= min && v <= max;

/** Энэ мэдрэгчийн нөхцөлийн алдаа: хэд хэдэн мэдрэгчтэй дүрэмд аль нь буруу болохыг ялгана. */
export function sensorError(c: Condition, all: readonly Condition[]): string | undefined {
  if (c.type !== 'sensor') return undefined;
  if (c.name === '') return tr('Мэдрэгч сонгоно уу');
  if (!Number.isFinite(c.value)) return tr('Хязгаарыг тоогоор оруулна уу');
  if (Math.abs(c.value) > 1e12) return tr('Хязгаар хэт их байна');
  const twin = all.some((x) => x !== c && x.type === 'sensor' && x.op === c.op && sameName(x.name, c.name));
  return twin ? tr('Нэг мэдрэгчийг нэг чиглэлд хоёр удаа хязгаарласан байна') : undefined;
}

/** Нэр нь туршихад хамаагүй. */
export function validate(r: RuleInput): Errors {
  const e: Errors = {};
  if (r.name.trim() === '') e.name = tr('Нэр оруулна уу');
  else if (r.name.trim().length > 200) e.name = tr('200 тэмдэгтээс ихгүй');
  if (r.conditions.length === 0) e.conditions = tr('Дор хаяж нэг нөхцөл нэмнэ үү');
  for (const c of r.conditions) {
    if (c.type === 'speed' && !(Number.isInteger(c.over_kmh) && c.over_kmh >= 1 && c.over_kmh <= 300)) {
      e.speed = `1–${String(Math.floor(distance(300)))} ${speedUnit()}`;
    }
    if (c.type === 'geofence' && c.geofence_ids.length + c.geofence_group_ids.length === 0) {
      e.geofence = tr('Геозон эсвэл бүлэг сонгоно уу');
    }
    if (c.type === 'sensor') {
      const wrong = sensorError(c, r.conditions);
      if (wrong && !e.sensor) e.sensor = wrong;
    }
    if (
      c.type === 'offline' &&
      !(within(c.moving_min, 5, MAX_MOVING_MIN) && within(c.stopped_min, 5, MAX_STOPPED_MIN))
    ) {
      e.offline = tr('Явж байхад 5 минутаас 24 цаг, зогсож байхад 5 минутаас 7 хоног');
    }
  }
  if (Number.isNaN(r.min_duration_s + r.cooldown_s)) e.duration = tr('Бүхэл тоо, 24 цагаас ихгүй');
  if (!r.scope.all && r.scope.unit_ids.length + r.scope.group_ids.length === 0)
    e.scope = tr('Машин эсвэл бүлэг сонгоно уу');
  if (r.schedule?.some((w) => w.days.length === 0)) e.schedule = tr('Цаг бүрд дор хаяж нэг өдөр сонгоно уу');
  else if (r.schedule?.some((w) => w.from === '' || w.to === '')) e.schedule = tr('Эхлэх, дуусах цагаа оруулна уу');
  return e;
}

export function durationText(s: number): string {
  const parts: string[] = [];
  const [h, m, sec] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), Math.round(s % 60)];
  if (h > 0) parts.push(tr('{0} цаг', String(h)));
  if (m > 0) parts.push(tr('{0} мин', String(m)));
  if (sec > 0 && h === 0) parts.push(tr('{0} сек', String(sec)));
  return parts.join(' ') || tr('0 сек');
}

/** `sensors`: мэдрэгчийн нэгж, төрлийг мэдэхэд; ачаалагдаагүй бол нэгжгүй. */
function sensorValueText(raw: number, s: RuleSensor | undefined): string {
  const own = s?.units_of_measure.length === 1 ? (s.units_of_measure[0] ?? '') : '';
  const { unit, factor } = localUnit(own);
  const value = factor === 1 ? raw : Number((raw * factor).toFixed(2));
  return `${String(value).replace('-', '−')}${unit ? ` ${unit}` : ''}`;
}

export function conditionText(c: Condition, sensors: readonly RuleSensor[] = []): string {
  switch (c.type) {
    case 'speed':
      return tr('{0}-ээс хурдан', `${String(fromKmh(c.over_kmh))} ${speedUnit()}`);
    case 'geofence': {
      const [n, g] = [c.geofence_ids.length, c.geofence_group_ids.length];
      const what = [n > 0 ? tr('{0} геозон', String(n)) : '', g > 0 ? tr('{0} бүлэг геозон', String(g)) : '']
        .filter(Boolean)
        .join(', ');
      return `${what || tr('геозон')}: ${c.state === 'inside' ? tr('дотор') : tr('гадна')}`;
    }
    case 'stopped':
      return tr('зогссон');
    case 'ignition':
      return c.on ? tr('асаалттай') : tr('унтраалттай');
    case 'moving':
      return tr('хөдөлсөн');
    case 'towing':
      return tr('унтраалттай байхад шилжсэн');
    case 'power_cut':
      return tr('тэжээл тасарсан');
    case 'sos':
      return tr('SOS товч дарсан');
    case 'gps_lost':
      return tr('GPS дохиогүй');
    case 'sensor': {
      const s = sensors.find((x) => sameName(x.name, c.name));
      if (s?.kind === 'digital' && c.value === DIGITAL_LIMIT)
        return `«${c.name}»: ${c.op === 'above' ? tr('тийм') : tr('үгүй')}`;
      return `«${c.name}» ${c.op === 'above' ? '>' : '<'} ${sensorValueText(c.value, s)}`;
    }
    case 'offline':
      return tr(
        'мэдээлэл ирээгүй: явж байхад {0}, зогсож байхад {1}',
        durationText(c.moving_min * 60),
        durationText(c.stopped_min * 60),
      );
  }
}
/** Жагсаалтын хоёр дахь мөр: «80 км/ц-ээс хурдан · 30 сек-ээс удаан». */
export function ruleText(r: RuleLogic, sensors: readonly RuleSensor[] = []): string {
  const text = r.conditions.map((c) => conditionText(c, sensors)).join(r.match === 'all' ? tr(' ба ') : tr(' эсвэл '));
  const first = text.charAt(0).toLocaleUpperCase(localeTag()) + text.slice(1);
  return [
    first,
    r.min_duration_s > 0 ? tr('{0} үргэлжилбэл', durationText(r.min_duration_s)) : '',
    scheduleText(r.schedule),
  ]
    .filter(Boolean)
    .join(' · ');
}

export function daysText(days: readonly number[]): string {
  const sorted = [...days].sort((a, b) => a - b);
  const key = sorted.join('');
  if (key === '1234567') return tr('Өдөр бүр');
  if (key === '12345') return tr('Ажлын өдөр');
  if (key === '67') return tr('Амралтын өдөр');
  return sorted.map((d) => DAY_LABEL[d - 1] ?? '').join(', ');
}
export function scheduleText(s: readonly Window[] | null): string {
  if (s === null) return '';
  return s.map((w) => `${daysText(w.days)}${w.from === w.to ? '' : ` ${w.from}–${w.to}`}`).join('; ');
}

/** Дүрмийн мэдрэгчүүдээс аль ч (харагдах) машинд байхгүй нь: нэрийг нь сольсон, устгасан. */
export function missingSensors(r: RuleLogic, sensors: readonly RuleSensor[]): string[] {
  const names = r.conditions.flatMap((c) => (c.type === 'sensor' ? [c.name] : []));
  return names.filter((n, i) => names.indexOf(n) === i && !sensors.some((s) => sameName(s.name, n)));
}

/** Нэг машинд өдөрт ногдох анхааруулга; үүнээс их бол хүн анзаарахаа болино. */
const NOISY_PER_DAY = 3;
export interface Verdict {
  perDay: number;
  noisy: boolean;
}
export function verdict(p: Preview): Verdict | null {
  const days = (Date.parse(p.to) - Date.parse(p.from)) / 86_400_000;
  if (p.units_checked === 0 || !(days > 0)) return null;
  const perDay = p.alerts_total / days;
  return { perDay, noisy: perDay / p.units_checked > NOISY_PER_DAY };
}

export type Thresholds = NonNullable<Preview['thresholds']>;

/** Хэт олон анхааруулгатай дүрэмд: олон биш болох хамгийн ойрын хязгаар. Өөрчлөх шаардлагагүй, эсвэл олдоогүй бол null. */
export function advisedThreshold(p: Preview): number | null {
  const x = p.thresholds;
  if (!x || !verdict(p)?.noisy) return null;
  const at = x.options.findIndex((o) => o.value === x.current);
  const calm = x.options
    .map((o, i) => ({
      value: o.value,
      away: Math.abs(i - at),
      calm: verdict({ ...p, alerts_total: o.alerts })?.noisy === false,
    }))
    .filter((o) => o.calm)
    .sort((a, b) => a.away - b.away);
  return calm[0]?.value ?? null;
}

export function thresholdText(r: RuleInput, x: Thresholds, value: number, sensors: readonly RuleSensor[]): string {
  if (x.kind === 'speed') return `${String(fromKmh(value))} ${speedUnit()}`;
  if (x.kind === 'duration') return value === 0 ? tr('шууд') : durationText(value);
  const c = x.condition === null ? undefined : r.conditions[x.condition];
  return sensorValueText(value, c?.type === 'sensor' ? sensors.find((s) => sameName(s.name, c.name)) : undefined);
}

export function applyThreshold(r: RuleInput, x: Thresholds, value: number): RuleInput {
  if (x.kind === 'duration') return { ...r, min_duration_s: value };
  return {
    ...r,
    conditions: r.conditions.map((c, i) => {
      if (i !== x.condition) return c;
      if (c.type === 'speed') return { ...c, over_kmh: value };
      return c.type === 'sensor' ? { ...c, value } : c;
    }),
  };
}
