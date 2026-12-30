'use client';
// Жолооч бүртгэх, засах маягт. Зураг, машиныг хадгалсны дараа дэлгэрэнгүй самбараас нэмнэ.
import { t as tr } from '@/i18n/t';
import { type SyntheticEvent, useEffect, useState } from 'react';
import { LeaveDialog } from '@/geofences/fields';
import { CustomInput } from '@/ui/CustomInput';
import { Field } from '@/ui/fields';
import { buildTree, type Group, listGroups } from '@/units/groups-api';
import { driverFields } from '@/units/unit-fields-api';
import { customValues } from '@/units/unit-form';
import type { FieldDef } from '@/units/units-list';
import { type DriverForm as Form, LICENCE_CLASSES, toForm, toPatch } from './driver-form';
import { type Driver, saveDriver } from './drivers-api';

export default function DriverForm({
  driver,
  groupRequired,
  onSaved,
  onCancel,
  onDirty,
  onError,
}: {
  driver: Driver | null;
  groupRequired: boolean;
  onSaved: (d: Driver) => void;
  onCancel: () => void;
  onDirty: (dirty: boolean) => void;
  onError: (err: unknown) => string;
}) {
  const [start] = useState(() => toForm(driver));
  const [f, setF] = useState<Form>(start);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Бүлэг, нэмэлт талбар ачаалагдаагүй ч бусдыг хадгалж болно.
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [defs, setDefs] = useState<FieldDef[]>([]);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const fail = () => {
      if (!cancelled) setFailed(true);
    };
    listGroups().then((g) => {
      if (!cancelled) setGroups(g);
    }, fail);
    driverFields.list().then((d) => {
      if (!cancelled) setDefs(d);
    }, fail);
    return () => {
      cancelled = true;
    };
  }, []);

  const stored = driver?.custom_fields ?? {};
  const { body, errors: found } = toPatch(f, start, typed, stored, defs, driver === null);
  const dirty = Object.keys(body).length > 0;
  useEffect(() => {
    onDirty(dirty);
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      onDirty(false);
      window.removeEventListener('beforeunload', warn);
    };
  }, [dirty, onDirty]);

  const set = (patch: Partial<Form>) => {
    setF((x) => ({ ...x, ...patch }));
    setErrors((e) => (Object.keys(e).length > 0 ? {} : e));
  };
  const submit = (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    const errs = { ...found, ...(groupRequired && f.group === '' ? { group: tr('Бүлэг сонгоно уу') } : {}) };
    setErrors(errs);
    if (Object.keys(errs).length > 0) {
      const form = e.currentTarget;
      requestAnimationFrame(() => {
        form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      });
      return;
    }
    if (!dirty) {
      onCancel();
      return;
    }
    setBusy(true);
    setError(null);
    saveDriver(driver?.id ?? null, body).then(onSaved, (err: unknown) => {
      setError(onError(err));
      setBusy(false);
    });
  };
  const input = (
    k: 'name' | 'phone' | 'licence_number' | 'licence_expires_on' | 'external_id',
    label: string,
    max: number,
    opts: { wide?: boolean; type?: string } = {},
  ) => (
    <Field label={label} error={errors[k]} wide={opts.wide ?? false}>
      {(id, invalid) => (
        <input
          id={id}
          className={opts.type === 'date' ? 'nm-input nm-num' : 'nm-input'}
          type={opts.type ?? 'text'}
          maxLength={max}
          autoFocus={k === 'name' && !driver}
          value={f[k]}
          aria-invalid={invalid || undefined}
          onChange={(e) => {
            set({ [k]: e.target.value });
          }}
        />
      )}
    </Field>
  );
  const classes = [...new Set([...LICENCE_CLASSES, ...start.classes])];
  const values = { ...customValues(stored, defs), ...typed };

  return (
    <form className="geo__form" onSubmit={submit} noValidate>
      <header className="geo__head">
        <h2>{driver ? tr('Жолооч засах') : tr('Шинэ жолооч')}</h2>
      </header>
      <div className="geo__fields">
        <div className="nm-formgrid">
          {input('name', tr('Нэр'), 200, { wide: true })}
          {input('phone', tr('Утас'), 64, { type: 'tel' })}
          <Field label={tr('Бүлэг')} error={errors['group']}>
            {(id, invalid) => (
              <select
                id={id}
                className="nm-select"
                value={f.group}
                aria-invalid={invalid || undefined}
                onChange={(e) => {
                  set({ group: e.target.value });
                }}
              >
                <option value="">{groupRequired ? tr('Сонгоно уу') : tr('Бүлэггүй')}</option>
                {/* Жагсаалт ачаалагдтал одоогийн бүлэг алга болж харагдахгүй. */}
                {driver?.group && !groups?.some((g) => g.id === driver.group?.id) && (
                  <option value={driver.group.id}>{driver.group.name}</option>
                )}
                {buildTree(groups ?? []).map((n) => (
                  <option key={n.group.id} value={n.group.id}>
                    {'\u00a0\u00a0'.repeat(n.depth)}
                    {n.group.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        <section className="ord-sec">
          <h3>{tr('Жолооны үнэмлэх')}</h3>
          <div className="nm-field">
            <span className="nm-field__label" id="drv-classes">
              {tr('Ангилал')}
            </span>
            <div className="drv-classes" role="group" aria-labelledby="drv-classes">
              {classes.map((c) => (
                <label key={c}>
                  <input
                    type="checkbox"
                    checked={f.classes.includes(c)}
                    onChange={(e) => {
                      set({ classes: e.target.checked ? [...f.classes, c] : f.classes.filter((x) => x !== c) });
                    }}
                  />
                  <span>{c}</span>
                </label>
              ))}
            </div>
          </div>
          <div className="nm-formgrid">
            {input('licence_number', tr('Дугаар'), 64)}
            {input('licence_expires_on', tr('Дуусах өдөр'), 10, { type: 'date' })}
          </div>
        </section>
        <section className="ord-sec">
          <h3>{tr('Бусад')}</h3>
          <div className="nm-formgrid">
            {defs.map((d) => (
              <CustomInput
                key={d.key}
                def={d}
                value={values[d.key] ?? ''}
                error={errors[d.key]}
                onChange={(v) => {
                  setTyped((t) => ({ ...t, [d.key]: v }));
                  setErrors({});
                }}
              />
            ))}
            {input('external_id', tr('Танай системийн код'), 128, { wide: true })}
            <Field label={tr('Тэмдэглэл')} wide>
              {(id) => (
                <textarea
                  id={id}
                  className="nm-input geo__desc"
                  rows={3}
                  maxLength={2000}
                  value={f.note}
                  onChange={(e) => {
                    set({ note: e.target.value });
                  }}
                />
              )}
            </Field>
          </div>
        </section>
        {failed && (
          <p className="nm-field__hint">
            {tr('Бүлэг эсвэл нэмэлт талбар ачаалагдсангүй. Бусад мэдээллийг хадгалж болно.')}
          </p>
        )}
        {error && (
          <p className="nm-field__error" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer className="geo__foot">
        <button
          type="button"
          className="nm-btn nm-btn--secondary"
          onClick={() => {
            if (dirty) setLeaving(true);
            else onCancel();
          }}
        >
          {tr('Болих')}
        </button>
        <button type="submit" className="nm-btn nm-btn--primary" disabled={busy}>
          {busy ? tr('Хадгалж байна…') : tr('Хадгалах')}
        </button>
      </footer>
      {leaving && (
        <LeaveDialog
          onStay={() => {
            setLeaving(false);
          }}
          onLeave={onCancel}
        />
      )}
    </form>
  );
}
