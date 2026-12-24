// Дүрмийн маягтын төлөв, загвар, шалгалт, товч тайлбар (UI-гүй, тестлэгдэнэ).
import type { AlertRule, Condition, Preview, RuleInput, RuleSensor, RuleLogic, Severity, Window } from './rules-api';

export const SEVERITY_LABEL: Record<Severity, string> = {
  info: 'Мэдээлэл',
  warning: 'Анхааруулга',
  critical: 'Ноцтой',
};
export const CONDITION_LABEL: Record<Condition['type'], string> = {
  speed: 'Хурд хэтэрсэн',
  geofence: 'Геозон',
  stopped: 'Зогссон',
  ignition: 'Асаалт',
  moving: 'Хөдөлгөөн',
  towing: 'Чирэх',
  power_cut: 'Тэжээл тасрах',
  sos: 'SOS товч',
  offline: 'Холболт тасрах',
  sensor: 'Мэдрэгч',
};
export const DAY_LABEL = ['Да', 'Мя', 'Лх', 'Пү', 'Ба', 'Бя', 'Ня'] as const;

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
    title: 'Хурд хэтрэх',
    text: 'Тогтоосон хурдаас хэтэрч, хэсэг хугацаанд үргэлжилбэл',
    rule: { ...base, name: 'Хурд хэтэрсэн', conditions: [newCondition('speed')], min_duration_s: 30 },
  },
  {
    key: 'enter',
    title: 'Геозонд орох',
    text: 'Агуулах, хил, хориотой бүс зэрэг газарт ороход',
    rule: { ...base, name: 'Геозонд орсон', severity: 'info', conditions: [zone('inside')] },
  },
  {
    key: 'leave',
    title: 'Геозоноос гарах',
    text: 'Зөвшөөрсөн бүсээс гарахад',
    rule: { ...base, name: 'Геозоноос гарсан', conditions: [zone('outside')] },
  },
  {
    key: 'stop',
    title: 'Удаан зогсох',
    text: 'Нэг газар тогтоосон хугацаанаас удаан зогсоход',
    rule: { ...base, name: 'Удаан зогссон', conditions: [newCondition('stopped')], min_duration_s: 2 * 3600 },
  },
  {
    key: 'idle',
    title: 'Сул зогсолт',
    text: 'Хөдөлгүүр асаалттай зогсож, түлш зарцуулахад',
    rule: {
      ...base,
      name: 'Сул зогсолт',
      conditions: [newCondition('stopped'), { type: 'ignition', on: true }],
      min_duration_s: 10 * 60,
    },
  },
  {
    key: 'ignition',
    title: 'Асах, унтрах',
    text: 'Хөдөлгүүр асах эсвэл унтрах үед',
    rule: { ...base, name: 'Хөдөлгүүр ассан', severity: 'info', conditions: [newCondition('ignition')], cooldown_s: 0 },
  },
  {
    key: 'after-hours',
    title: 'Ажлын бус цагт явах',
    text: 'Шөнө, амралтын өдөр машин хөдөлбөл',
    rule: {
      ...base,
      name: 'Ажлын бус цагт явсан',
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
    title: 'Холболт тасрах',
    text: 'Төхөөрөмжөөс мэдээлэл ирэхээ больвол',
    rule: { ...base, name: 'Холболт тасарсан', conditions: [newCondition('offline')] },
  },
  {
    key: 'power',
    title: 'Тэжээл тасрах',
    text: 'Төхөөрөмжийг салгах, аккумуляторыг авахад',
    rule: {
      ...base,
      name: 'Тэжээл тасарсан',
      severity: 'critical',
      conditions: [newCondition('power_cut')],
      cooldown_s: 0,
    },
  },
  {
    key: 'towing',
    title: 'Чирэх, ачих',
    text: 'Хөдөлгүүр унтраалттай байхад машин шилжвэл',
    rule: { ...base, name: 'Машиныг чирсэн', severity: 'critical', conditions: [newCondition('towing')] },
  },
  {
    key: 'sensor',
    title: 'Мэдрэгчийн хязгаар',
    text: 'Хүчдэл, температур, түлш зэрэг утга хязгаараас гарахад',
    rule: { ...base, name: 'Мэдрэгчийн хязгаар', conditions: [newCondition('sensor')], min_duration_s: 5 * 60 },
  },
  {
    key: 'sos',
    title: 'SOS товч',
    text: 'Жолооч яаралтай тусламжийн товч дарвал',
    rule: { ...base, name: 'SOS', severity: 'critical', conditions: [newCondition('sos')], cooldown_s: 0 },
  },
];

export const toInput = (r: AlertRule): RuleInput => ({
  name: r.name,
  severity: r.severity,
  enabled: r.enabled,
  message: r.message,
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
  if (c.name === '') return 'Мэдрэгч сонгоно уу';
  if (!Number.isFinite(c.value)) return 'Хязгаарыг тоогоор оруулна уу';
  if (Math.abs(c.value) > 1e12) return 'Хязгаар хэт их байна';
  const twin = all.some((x) => x !== c && x.type === 'sensor' && x.op === c.op && sameName(x.name, c.name));
  return twin ? 'Нэг мэдрэгчийг нэг чиглэлд хоёр удаа хязгаарласан байна' : undefined;
}

/** Нэр нь туршихад хамаагүй. */
export function validate(r: RuleInput): Errors {
  const e: Errors = {};
  if (r.name.trim() === '') e.name = 'Нэр оруулна уу';
  else if (r.name.trim().length > 200) e.name = '200 тэмдэгтээс ихгүй';
  if (r.conditions.length === 0) e.conditions = 'Дор хаяж нэг нөхцөл нэмнэ үү';
  for (const c of r.conditions) {
    if (c.type === 'speed' && !(Number.isInteger(c.over_kmh) && c.over_kmh >= 1 && c.over_kmh <= 300)) {
      e.speed = '1–300 км/ц';
    }
    if (c.type === 'geofence' && c.geofence_ids.length + c.geofence_group_ids.length === 0) {
      e.geofence = 'Геозон эсвэл бүлэг сонгоно уу';
    }
    if (c.type === 'sensor') {
      const wrong = sensorError(c, r.conditions);
      if (wrong && !e.sensor) e.sensor = wrong;
    }
    if (
      c.type === 'offline' &&
      !(within(c.moving_min, 5, MAX_MOVING_MIN) && within(c.stopped_min, 5, MAX_STOPPED_MIN))
    ) {
      e.offline = 'Явж байхад 5 минутаас 24 цаг, зогсож байхад 5 минутаас 7 хоног';
    }
  }
  if (Number.isNaN(r.min_duration_s + r.cooldown_s)) e.duration = 'Бүхэл тоо, 24 цагаас ихгүй';
  if (!r.scope.all && r.scope.unit_ids.length + r.scope.group_ids.length === 0)
    e.scope = 'Машин эсвэл бүлэг сонгоно уу';
  if (r.schedule?.some((w) => w.days.length === 0)) e.schedule = 'Цаг бүрд дор хаяж нэг өдөр сонгоно уу';
  else if (r.schedule?.some((w) => w.from === '' || w.to === '')) e.schedule = 'Эхлэх, дуусах цагаа оруулна уу';
  return e;
}

export function durationText(s: number): string {
  const parts: string[] = [];
  const [h, m, sec] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), Math.round(s % 60)];
  if (h > 0) parts.push(`${String(h)} цаг`);
  if (m > 0) parts.push(`${String(m)} мин`);
  if (sec > 0 && h === 0) parts.push(`${String(sec)} сек`);
  return parts.join(' ') || '0 сек';
}

/** `sensors`: мэдрэгчийн нэгж, төрлийг мэдэхэд; ачаалагдаагүй бол нэгжгүй. */
export function conditionText(c: Condition, sensors: readonly RuleSensor[] = []): string {
  switch (c.type) {
    case 'speed':
      return `${String(c.over_kmh)} км/ц-ээс хурдан`;
    case 'geofence': {
      const [n, g] = [c.geofence_ids.length, c.geofence_group_ids.length];
      const what = [n > 0 ? `${String(n)} геозон` : '', g > 0 ? `${String(g)} бүлэг геозон` : '']
        .filter(Boolean)
        .join(', ');
      return `${what || 'геозон'}: ${c.state === 'inside' ? 'дотор' : 'гадна'}`;
    }
    case 'stopped':
      return 'зогссон';
    case 'ignition':
      return c.on ? 'асаалттай' : 'унтраалттай';
    case 'moving':
      return 'хөдөлсөн';
    case 'towing':
      return 'унтраалттай байхад шилжсэн';
    case 'power_cut':
      return 'тэжээл тасарсан';
    case 'sos':
      return 'SOS товч дарсан';
    case 'sensor': {
      const s = sensors.find((x) => sameName(x.name, c.name));
      if (s?.kind === 'digital' && c.value === DIGITAL_LIMIT)
        return `«${c.name}»: ${c.op === 'above' ? 'тийм' : 'үгүй'}`;
      const unit = s?.units_of_measure.length === 1 ? s.units_of_measure[0] : '';
      return `«${c.name}» ${c.op === 'above' ? '>' : '<'} ${String(c.value).replace('-', '−')}${unit ? ` ${unit}` : ''}`;
    }
    case 'offline':
      return `мэдээлэл ирээгүй: явж байхад ${durationText(c.moving_min * 60)}, зогсож байхад ${durationText(c.stopped_min * 60)}`;
  }
}
/** Жагсаалтын хоёр дахь мөр: «80 км/ц-ээс хурдан · 30 сек-ээс удаан». */
export function ruleText(r: RuleLogic, sensors: readonly RuleSensor[] = []): string {
  const text = r.conditions.map((c) => conditionText(c, sensors)).join(r.match === 'all' ? ' ба ' : ' эсвэл ');
  const first = text.charAt(0).toLocaleUpperCase('mn') + text.slice(1);
  return [first, r.min_duration_s > 0 ? `${durationText(r.min_duration_s)} үргэлжилбэл` : '', scheduleText(r.schedule)]
    .filter(Boolean)
    .join(' · ');
}

export function daysText(days: readonly number[]): string {
  const sorted = [...days].sort((a, b) => a - b);
  const key = sorted.join('');
  if (key === '1234567') return 'Өдөр бүр';
  if (key === '12345') return 'Ажлын өдөр';
  if (key === '67') return 'Амралтын өдөр';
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
