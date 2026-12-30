// «Мэдрэгч» нөхцөлийн талбарууд: аль мэдрэгч, аль тийш, ямар хязгаар.
import { t } from '@/i18n/t';
import { Field } from '@/ui/fields';
import { DIGITAL_LIMIT, sameName } from './rule-form';
import type { Condition, RuleSensor } from './rules-api';

type SensorCondition = Extract<Condition, { type: 'sensor' }>;

export function SensorFields({
  c,
  error,
  sensors,
  onChange,
}: {
  c: SensorCondition;
  error: string | undefined;
  /** null: ачаалж байна. */
  sensors: readonly RuleSensor[] | null;
  onChange: (c: SensorCondition) => void;
}) {
  if (sensors?.length === 0 && c.name === '') {
    return (
      <>
        <p className="nm-muted ar-note">
          {t('Мэдрэгч алга. Эхлээд машины хуудасны «Мэдрэгч» хэсэгт нэмээд, бусад машин руу хуулна уу.')}
        </p>
        {error && <span className="nm-field__error">{error}</span>}
      </>
    );
  }
  const s = sensors?.find((x) => sameName(x.name, c.name));
  const digital = s?.kind === 'digital';
  const mixed = (s?.units_of_measure.length ?? 0) > 1;
  const unit = mixed ? '' : (s?.units_of_measure[0] ?? '');
  const options: readonly [SensorCondition['op'], string][] = digital
    ? [
        ['above', t('Тийм болбол')],
        ['below', t('Үгүй болбол')],
      ]
    : [
        ['below', t('Доош буувал')],
        ['above', t('Дээш гарвал')],
      ];
  const bad = (part: 'name' | 'value'): string | undefined =>
    (c.name === '') === (part === 'name') ? error : undefined;
  return (
    <>
      <Field
        label={t('Мэдрэгч')}
        error={bad('name')}
        hint={s && t('{0} машинд байна. Ийм нэртэй мэдрэгчгүй машинд ажиллахгүй', String(s.unit_count))}
      >
        {(id, invalid) => (
          <select
            id={id}
            className="nm-select"
            value={s?.name ?? c.name}
            disabled={sensors === null}
            aria-invalid={invalid}
            onChange={(e) => {
              const next = sensors?.find((x) => x.name === e.target.value);
              const name = e.target.value;
              if (next?.kind === 'digital') onChange({ ...c, name, op: 'above', value: DIGITAL_LIMIT });
              // Өөр хэмжигдэхүүний хязгаар утгагүй болно.
              else onChange({ ...c, name, value: digital || name !== c.name ? NaN : c.value });
            }}
          >
            {c.name === '' && <option value="">{sensors === null ? t('Ачаалж байна…') : t('Сонгоно уу')}</option>}
            {c.name !== '' && !s && <option value={c.name}>{c.name}</option>}
            {sensors?.map((x) => (
              <option key={x.name} value={x.name}>
                {[x.name, x.units_of_measure.filter(Boolean).join(' / ')].filter(Boolean).join(', ')}
              </option>
            ))}
          </select>
        )}
      </Field>
      {sensors !== null && c.name !== '' && !s && (
        <p className="ar-table__warn">{t('Ийм нэртэй мэдрэгчтэй машин алга. Нэр нь солигдсон бол дахин сонгоно уу')}</p>
      )}
      {mixed && (
        <p className="ar-table__warn">
          {t(
            'Машинууд өөр өөр нэгжтэй ({0}): нэг хязгаар бүгдэд нь тохирохгүй. Доор ижил нэгжтэй машинуудаа сонгоно уу',
            s?.units_of_measure.map((u) => u || t('нэгжгүй')).join(', '),
          )}
        </p>
      )}
      {c.name !== '' && (
        <div className="ar-limit">
          <div className="nm-segmented" role="group" aria-label={t('Хязгаарын чиглэл')}>
            {options.map(([op, label]) => (
              <button
                key={op}
                type="button"
                aria-pressed={c.op === op}
                onClick={() => {
                  onChange({ ...c, op });
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {!digital && (
            <Field label={unit ? t('Хязгаар, {0}', unit) : t('Хязгаар')} error={bad('value')}>
              {(id, invalid) => (
                <input
                  id={id}
                  type="number"
                  step="any"
                  className="nm-input nm-num ar-short"
                  value={Number.isNaN(c.value) ? '' : c.value}
                  aria-invalid={invalid}
                  onChange={(e) => {
                    onChange({ ...c, value: e.target.valueAsNumber });
                  }}
                />
              )}
            </Field>
          )}
        </div>
      )}
    </>
  );
}
