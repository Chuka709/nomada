// Дүрмийн өөрийн текст: хувьсагч, шалгалт, жишээ (UI-гүй, тестлэгдэнэ). Жинхэнэ текстийг сан анхааруулга үүсэх мөчид
// бөглөнө (`app.render_alert_message()`); энд зөвхөн бичиж байхад нь харуулах жишээ.
import { t } from '@/i18n/t';
import { durationText } from './rule-form';
import type { RuleInput, RuleSensor } from './rules-api';

/** schemas/alert-rules/message-variables.json-той ижил. */
export const VARIABLES = [
  { key: 'unit', label: t('Машин') },
  { key: 'plate', label: t('Улсын дугаар') },
  { key: 'place', label: t('Газар') },
  { key: 'speed', label: t('Хурд') },
  { key: 'duration', label: t('Хугацаа#үргэлжлэх') },
  { key: 'sensor', label: t('Мэдрэгчийн утга') },
  { key: 'time', label: t('Цаг#мөч') },
  { key: 'rule', label: t('Дүрмийн нэр') },
] as const;
type Key = (typeof VARIABLES)[number]['key'];
export const MAX_MESSAGE = 300;
const TOKEN = new RegExp(`\\{(${VARIABLES.map((v) => v.key).join('|')})\\}`, 'g');

export function messageError(text: string | null): string | undefined {
  if (text === null) return undefined;
  if (text.trim().length > MAX_MESSAGE) return t('{0} тэмдэгтээс ихгүй', String(MAX_MESSAGE));
  const rest = text.replace(TOKEN, '');
  const wrong = /\{[^{}]*\}/.exec(rest)?.[0];
  if (wrong) return t('«{0}» гэсэн хувьсагч алга. Доорх товчоор оруулна уу', wrong);
  return /[{}]/.test(rest) ? t('Хаалт { } дутуу байна. Хувьсагчийг доорх товчоор оруулна уу') : undefined;
}

export interface Sample {
  unit: string;
  plate: string;
  place: string;
  time: string;
}
/** Дүрмийн нөхцөлд тохирсон жишээ утгууд. */
export function sampleValues(r: RuleInput, s: Sample, sensors: readonly RuleSensor[]): Record<Key, string> {
  const speed = r.conditions.find((c) => c.type === 'speed');
  const readings = r.conditions.flatMap((c) => {
    if (c.type !== 'sensor' || c.name === '' || !Number.isFinite(c.value)) return [];
    const known = sensors.find((x) => x.name.toLowerCase() === c.name.toLowerCase());
    if (known?.kind === 'digital') return [`${c.name}: ${c.op === 'above' ? t('тийм') : t('үгүй')}`];
    const value = Number((c.value + (c.op === 'above' ? 0.6 : -0.6)).toFixed(2));
    const unit = known?.units_of_measure.length === 1 ? ` ${known.units_of_measure[0] ?? ''}`.trimEnd() : '';
    return [`${c.name}: ${String(value).replace('-', '−')}${unit}`];
  });
  return {
    ...s,
    speed: speed && Number.isFinite(speed.over_kmh) ? String(speed.over_kmh + 12) : '64',
    duration: durationText(Number.isFinite(r.min_duration_s) ? r.min_duration_s : 0),
    sensor: readings.join(', ') || '—',
    rule: r.name.trim() || t('Дүрмийн нэр'),
  };
}
/** Нэг дамжилтаар: утга доторх «{unit}»-ийг дахин орлуулахгүй. */
export const fill = (text: string, values: Record<Key, string>): string =>
  text.trim().replace(TOKEN, (_, key: Key) => values[key]);
