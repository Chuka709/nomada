// Дүрмийн маягтын төлөв, загвар, шалгалт, товч тайлбар (UI-гүй, тестлэгдэнэ).
import type { AlertRule, Condition, Preview, RuleInput, RuleLogic, Severity, Window } from './rules-api';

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
};
export const DAY_LABEL = ['Да', 'Мя', 'Лх', 'Пү', 'Ба', 'Бя', 'Ня'] as const;

export const newCondition = (type: Condition['type']): Condition => {
  switch (type) {
    case 'speed':
      return { type, over_kmh: 80 };
    case 'geofence':
      return { type, state: 'inside', geofence_ids: [], geofence_group_ids: [] };
    case 'stopped':
      return { type };
    case 'ignition':
      return { type, on: true };
  }
};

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
];

export const toInput = (r: AlertRule): RuleInput => ({
  name: r.name,
  severity: r.severity,
  enabled: r.enabled,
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
  Record<'name' | 'conditions' | 'speed' | 'geofence' | 'scope' | 'schedule' | 'duration', string>
>;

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

export function conditionText(c: Condition): string {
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
  }
}
/** Жагсаалтын хоёр дахь мөр: «80 км/ц-ээс хурдан · 30 сек-ээс удаан». */
export function ruleText(r: RuleLogic): string {
  const text = r.conditions.map(conditionText).join(r.match === 'all' ? ' ба ' : ' эсвэл ');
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
