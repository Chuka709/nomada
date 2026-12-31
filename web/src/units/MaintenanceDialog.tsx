'use client';
// Төлөвлөгөө нэмэх (нэг дор олон машинд), засах цонх; «Хийсэн» гэж тэмдэглэх цонх.
import { t } from '@/i18n/t';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { Dialog } from '@/ui/dialogs';
import { Field } from '@/ui/fields';
import { distanceUnit } from '@/ui/units';
import { addDays } from '@/ui/zone';
import { UnitPicker } from './copy-parts';
import { type BriefUnit, type Group, listBriefUnits, listGroups } from './groups-api';
import {
  completePlan,
  createPlans,
  emptyValues,
  type Errors,
  fromPlan,
  type MaintenancePlan,
  toPayload,
  updatePlan,
  type Values,
  whole,
} from './maintenance-api';

const COMMON = [
  t('Хөдөлгүүрийн тос'),
  t('Агаар шүүгч'),
  t('Дугуй сэлгэх'),
  t('Техникийн үзлэг'),
  t('Тоормосны наклад'),
];

export type Editing =
  | { what: 'add'; unit: { id: string; name: string } | null }
  | { what: 'edit'; plan: MaintenancePlan }
  | { what: 'done'; plan: MaintenancePlan };
interface Props {
  today: string;
  /** `note` — хэдийг нэмсэн, алгассан тухай мөр. */
  onSaved: (note: string) => void;
  onClose: () => void;
  onError: (err: unknown) => string;
}

export default function MaintenanceDialog({
  editing,
  onDelete,
  ...rest
}: Props & { editing: Editing; onDelete: (p: MaintenancePlan) => void }) {
  return editing.what === 'done' ? (
    <Done plan={editing.plan} {...rest} />
  ) : (
    <Edit editing={editing} onDelete={onDelete} {...rest} />
  );
}

function Shell({
  title,
  busy,
  ready,
  action,
  error,
  submit,
  onClose,
  extra,
  children,
}: {
  title: string;
  busy: boolean;
  ready: boolean;
  action: string;
  error: string;
  submit: () => Promise<void>;
  onClose: () => void;
  extra?: ReactNode;
  children: ReactNode;
}) {
  const formId = useId();
  return (
    <Dialog title={title} onClose={onClose}>
      <form
        id={formId}
        className="nm-dialog__body uf-dialog__fields"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && ready) void submit();
        }}
      >
        {children}
        {error && (
          <p className="nm-field__error" role="alert">
            {error}
          </p>
        )}
      </form>
      <div className="nm-dialog__footer">
        {extra}
        <button type="button" className="nm-btn nm-btn--secondary" disabled={busy} onClick={onClose}>
          {t('Болих')}
        </button>
        <button type="submit" form={formId} className="nm-btn nm-btn--primary" disabled={busy || !ready}>
          {busy ? t('Хадгалж байна…') : action}
        </button>
      </div>
    </Dialog>
  );
}

function Edit({
  editing,
  today,
  onSaved,
  onClose,
  onDelete,
  onError,
}: Props & { editing: Exclude<Editing, { what: 'done' }>; onDelete: (p: MaintenancePlan) => void }) {
  const plan = editing.what === 'edit' ? editing.plan : null;
  const fixed = editing.what === 'edit' ? editing.plan.unit : editing.unit;
  const [v, setV] = useState<Values>(plan ? fromPlan(plan) : emptyValues(today));
  const [errors, setErrors] = useState<Errors>({});
  const [picked, setPicked] = useState<string[]>(fixed ? [fixed.id] : []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const listId = useId();

  const submit = async () => {
    const p = toPayload(v, today);
    if (!p.ok) {
      setErrors(p.errors);
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (plan) {
        await updatePlan(plan.id, p.body);
        onSaved('');
        return;
      }
      const r = await createPlans(picked, p.body);
      onSaved(
        r.skipped === 0
          ? t('{0} машинд нэмлээ', r.created)
          : t('{0} машинд нэмлээ. {1} машинд ижил нэртэй нь бий тул алгаслаа', String(r.created), String(r.skipped)),
      );
    } catch (err) {
      setError(onError(err));
      setBusy(false);
    }
  };
  const input = (k: keyof Values, label: string, o: { hint?: string; suffix?: string; date?: boolean } = {}) => (
    <Field label={o.suffix ? `${label}, ${o.suffix}` : label} error={errors[k]} hint={o.hint}>
      {(id, bad) => (
        <input
          id={id}
          className={`nm-input${k === 'name' ? '' : ' nm-num'}`}
          type={o.date ? 'date' : 'text'}
          {...(o.date ? { min: '1990-01-01', max: today } : { maxLength: k === 'name' ? 100 : 12 })}
          {...(k === 'name' ? { list: listId } : o.date ? {} : { inputMode: 'numeric' as const })}
          value={v[k]}
          aria-invalid={bad}
          onChange={(e) => {
            setV({ ...v, [k]: e.target.value });
            setErrors({ ...errors, [k]: undefined });
          }}
        />
      )}
    </Field>
  );
  const usage = v.every_km.trim() !== '' || v.every_hours.trim() !== '';
  return (
    <Shell
      title={plan ? plan.name : t('Засвар үйлчилгээ нэмэх')}
      busy={busy}
      ready={plan !== null || picked.length > 0}
      action={plan ? t('Хадгалах') : t('Нэмэх')}
      error={error}
      submit={submit}
      onClose={onClose}
      extra={
        plan && (
          <button
            type="button"
            className="nm-btn nm-btn--ghost uf-table__del docs-dialog__del"
            disabled={busy}
            onClick={() => {
              onDelete(plan);
            }}
          >
            {t('Устгах')}
          </button>
        )
      }
    >
      {fixed && <p className="nm-muted docs-dialog__unit">{fixed.name}</p>}
      {input('name', t('Юу хийх'))}
      <datalist id={listId}>
        {COMMON.map((x) => (
          <option key={x} value={x} />
        ))}
      </datalist>
      <div className="mnt-every" role="group" aria-label={t('Давтамж')}>
        {input('every_km', t('Гүйлт'), { suffix: distanceUnit() })}
        {input('every_hours', t('Мото цаг'))}
        {input('every_months', t('Хугацаа, сараар'))}
      </div>
      <p className="nm-muted mnt-hint">
        {t('Дор хаяж нэгийг оруулна. Хэд хэдийг оруулбал аль түрүүлж болсноор сануулна.')}
      </p>
      {input('done_on', t('Сүүлд хийсэн өдөр'), {
        date: true,
        hint: t('Мэдэхгүй бол өнөөдрийг үлдээгээд, түүнээс хойш явснаа доор бичнэ үү'),
      })}
      {usage && (
        <div className="docs-dialog__pair">
          {v.every_km.trim() !== '' &&
            input('extra_km', t('Нэмж тооцох гүйлт'), {
              suffix: distanceUnit(),
              hint: t('Nomada-д бүртгэгдээгүй явсан зай'),
            })}
          {v.every_hours.trim() !== '' && input('extra_hours', t('Нэмж тооцох мото цаг'))}
        </div>
      )}
      <Note
        value={v.note}
        onChange={(note) => {
          setV({ ...v, note });
        }}
      />
      {!fixed && <Units picked={picked} busy={busy} onChange={setPicked} onError={onError} />}
    </Shell>
  );
}

function Note({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <Field label={t('Тэмдэглэл')}>
      {(id) => (
        <textarea
          id={id}
          className="nm-input docs-dialog__note"
          rows={2}
          maxLength={1000}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
          }}
        />
      )}
    </Field>
  );
}

function Units({
  picked,
  busy,
  onChange,
  onError,
}: {
  picked: string[];
  busy: boolean;
  onChange: (ids: string[]) => void;
  onError: (err: unknown) => string;
}) {
  const [data, setData] = useState<{ units: BriefUnit[]; groups: Group[] } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    Promise.all([listBriefUnits(), listGroups()]).then(
      ([units, groups]) => {
        if (!cancelled) setData({ units, groups });
      },
      (err: unknown) => {
        if (!cancelled) setError(onError(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [onError]);
  if (error)
    return (
      <p className="nm-field__error" role="alert">
        {error}
      </p>
    );
  if (!data) return <p className="nm-muted">{t('Ачаалж байна…')}</p>;
  return (
    <UnitPicker units={data.units} groups={data.groups} sensors={0} picked={picked} busy={busy} onChange={onChange} />
  );
}

function Done({ plan, today, onSaved, onClose, onError }: Props & { plan: MaintenancePlan }) {
  const first = addDays(plan.done_on, 1);
  const [on, setOn] = useState(today);
  const [cost, setCost] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<{ on?: string; cost?: string }>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async () => {
    const sum = whole(cost, 0, 2_000_000_000);
    const bad: typeof errors = {};
    if (!on || on < first || on > today) bad.on = t('{0}-оос өнөөдрийг хүртэл сонгоно уу', first);
    if (sum === undefined) bad.cost = t('Бүхэл тоогоор бичнэ үү');
    setErrors(bad);
    if (bad.on || sum === undefined) return;
    setBusy(true);
    setError('');
    try {
      await completePlan(plan.id, { done_on: on, cost: sum, note: note.trim() || null });
      onSaved(t('Тэмдэглэлээ. Дараагийн тооцоо шинээр эхэллээ'));
    } catch (err) {
      setError(onError(err));
      setBusy(false);
    }
  };
  // Өнөөдөр хийсэн гэж аль хэдийн бүртгэлтэй: дахин тэмдэглэх өдөр алга.
  const closed = first > today;
  return (
    <Shell
      title={t('{0}: хийсэн', plan.name)}
      busy={busy}
      ready={!closed}
      action={t('Тэмдэглэх')}
      error={closed ? t('Өнөөдөр хийсэн гэж бүртгэлтэй байна') : error}
      submit={submit}
      onClose={onClose}
    >
      <p className="nm-muted docs-dialog__unit">
        {plan.unit.name} · {t('сүүлд {0}', plan.done_on)}
      </p>
      <div className="docs-dialog__pair">
        <Field label={t('Хийсэн өдөр')} error={errors.on}>
          {(id, bad) => (
            <input
              id={id}
              type="date"
              className="nm-input nm-num"
              min={first}
              max={today}
              value={on}
              aria-invalid={bad}
              onChange={(e) => {
                setOn(e.target.value);
              }}
            />
          )}
        </Field>
        <Field label={t('Зардал, ₮')} error={errors.cost}>
          {(id, bad) => (
            <input
              id={id}
              className="nm-input nm-num"
              inputMode="numeric"
              maxLength={14}
              value={cost}
              aria-invalid={bad}
              onChange={(e) => {
                setCost(e.target.value);
              }}
            />
          )}
        </Field>
      </div>
      <Note value={note} onChange={setNote} />
    </Shell>
  );
}
