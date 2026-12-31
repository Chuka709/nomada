'use client';

// Дүрмийн маягт: загвар → нөхцөл → машин → цаг → мэдэгдэл; баруун талд түүхээр туршсан дүн.
import { t as tr } from '@/i18n/t';
import { type ReactNode, type SyntheticEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { type Geofence, listGeofences } from '@/geofences/geofence-api';
import { type GeofenceGroup, listGeofenceGroups } from '@/geofences/geofence-groups-api';
import { Field } from '@/ui/fields';
import { type BriefUnit, buildTree, type Group, listBriefUnits, listGroups, loadAccess } from '@/units/groups-api';
import { fromKmh, speedUnit, toKmh } from '@/ui/units';
import { MessageField } from './MessageField';
import { messageError, sampleValues } from './message-text';
import { StepsField } from './StepsField';
import { cleanSteps, stepsError } from './steps-text';
import { PickList } from './PickList';
import { PreviewPanel } from './PreviewPanel';
import { SensorFields } from './SensorFields';
import {
  CONDITION_LABEL,
  DAY_LABEL,
  type Errors,
  newCondition,
  sensorError,
  SEVERITY_LABEL,
  TEMPLATES,
  toInput,
  toLogic,
  validate,
  addable,
  applyThreshold,
  thresholdText,
  isOffline,
  isUrgent,
  MAX_MOVING_MIN,
  MAX_STOPPED_MIN,
  withConditions,
} from './rule-form';
import {
  type AlertRule,
  type Condition,
  createRule,
  listRuleSensors,
  type Preview,
  previewRule,
  type RuleInput,
  type RuleSensor,
  type Severity,
  updateRule,
  type Window,
} from './rules-api';

interface Lists {
  units: BriefUnit[];
  groups: Group[];
  zones: Geofence[];
  zoneGroups: GeofenceGroup[];
  sensors: RuleSensor[];
}

export function RuleEditor({
  rule,
  template,
  onClose,
  onSaved,
  onError,
}: {
  rule: AlertRule | null;
  /** Шинэ дүрмийг энэ загвараас шууд эхэлнэ (`TEMPLATES`-ийн key). */
  template?: string | null;
  onClose: () => void;
  onSaved: (r: AlertRule) => void;
  onError: (err: unknown) => string;
}) {
  const [form, setForm] = useState<RuleInput | null>(
    rule ? toInput(rule) : (TEMPLATES.find((t) => t.key === template)?.rule ?? null),
  );
  const [lists, setLists] = useState<Lists | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [allowAll, setAllowAll] = useState(true);
  const [errors, setErrors] = useState<Errors & { message?: string; steps?: string }>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const [tested, setTested] = useState<{ logic: string; result: Preview } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const titleId = useId();

  useEffect(() => {
    let cancelled = false;
    Promise.all([listBriefUnits(), listGroups(), listGeofences(), listGeofenceGroups(), listRuleSensors()]).then(
      ([units, groups, zones, zoneGroups, sensors]) => {
        if (!cancelled) setLists({ units, groups, zones, zoneGroups, sensors });
      },
      (err: unknown) => {
        if (!cancelled) setListError(onError(err));
      },
    );
    void loadAccess().then((a) => {
      if (cancelled) return;
      const all = a.unitAccess === 'all';
      setAllowAll(all);
      // Загвараас шууд нээсэн шинэ дүрэм: эрх нь ачаалагдахаас өмнө «бүх машин» сонгогдсон байдаг.
      if (!all && !rule) setForm((f) => f && { ...f, scope: { ...f.scope, all: false } });
    });
    return () => {
      cancelled = true;
    };
  }, [onError, attempt, rule]);

  const groupOptions = useMemo(
    () =>
      buildTree(lists?.groups ?? []).map((n) => ({
        id: n.group.id,
        name: n.group.name,
        note: tr('{0} машин', String(n.group.unit_count)),
        depth: n.depth,
      })),
    [lists],
  );
  const unitOptions = useMemo(
    () =>
      (lists?.units ?? []).map((u) => ({
        id: u.id,
        name: u.name,
        note: u.plate_number === u.name ? '' : (u.plate_number ?? ''),
      })),
    [lists],
  );
  const zoneOptions = useMemo(() => (lists?.zones ?? []).map((g) => ({ id: g.id, name: g.name })), [lists]);

  if (listError !== null) {
    return (
      <section className="settings-main" aria-labelledby={titleId}>
        <Head id={titleId} title={rule ? tr('Дүрэм засах') : tr('Дүрэм нэмэх')} onBack={onClose} />
        <div className="nm-empty" role="alert">
          <p>{listError}</p>
          <button
            type="button"
            className="nm-btn nm-btn--secondary nm-btn--sm"
            onClick={() => {
              setListError(null);
              setAttempt((n) => n + 1);
            }}
          >
            {tr('Дахин оролдох')}
          </button>
        </div>
      </section>
    );
  }
  if (form === null) {
    return (
      <section className="settings-main" aria-labelledby={titleId}>
        <Head id={titleId} title={tr('Дүрэм нэмэх')} onBack={onClose}>
          {tr('Аль тохиолдолд анхааруулга авах вэ? Загвар сонгоод дараагийн алхамд нарийвчилна.')}
        </Head>
        <ul className="ar-templates">
          {TEMPLATES.map((t) => (
            <li key={t.key}>
              <button
                type="button"
                onClick={() => {
                  // Бүлгээр хязгаарлагдсан хэрэглэгч «бүх машин» сонгохгүй.
                  setForm(allowAll ? t.rule : { ...t.rule, scope: { ...t.rule.scope, all: false } });
                  // Доод талын загварыг дарахад маягт дунд хэсгээсээ биш, эхнээсээ нээгдэнэ.
                  requestAnimationFrame(() => {
                    document.getElementById(titleId)?.scrollIntoView({ block: 'center' });
                  });
                }}
              >
                <span className="nm-strong">{t.title}</span>
                <span className="nm-muted">{t.text}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    );
  }

  const set = (patch: Partial<RuleInput>) => {
    setForm((f) => f && { ...f, ...patch });
  };
  const setCondition = (i: number, c: Condition) => {
    set({ conditions: form.conditions.map((x, k) => (k === i ? c : x)) });
  };
  const logic = toLogic(form);
  const logicKey = JSON.stringify(logic);
  const unused = addable(form.conditions);
  const urgent = isUrgent(form.conditions);
  const offline = isOffline(form.conditions);
  const shown =
    lists?.units.find((u) => form.scope.unit_ids.includes(u.id)) ?? (form.scope.all ? lists?.units[0] : undefined);
  const sample = {
    unit: shown?.name ?? tr('Приус'),
    plate: shown ? (shown.plate_number ?? shown.name) : tr('1234 УБА'),
    place: lists?.zones[0]?.name ?? tr('Төв агуулах'),
    time: '14:05',
  };
  const setConditions = (conditions: Condition[]) => {
    setForm((f) => f && withConditions(f, conditions));
  };

  const check = (ignoreName: boolean): boolean => {
    const e: Errors & { message?: string; steps?: string } = validate(form);
    // Нэр, текст туршихад хамаагүй.
    if (ignoreName) delete e.name;
    else {
      const wrong = messageError(form.message);
      if (wrong) e.message = wrong;
      const steps = stepsError(form.steps);
      if (steps) e.steps = steps;
    }
    setErrors(e);
    if (Object.keys(e).length === 0) return true;
    requestAnimationFrame(() => {
      formRef.current?.querySelector('.nm-field__error')?.scrollIntoView({ block: 'center' });
    });
    return false;
  };
  const submit = (ev: SyntheticEvent) => {
    ev.preventDefault();
    if (busy || !check(false)) return;
    setBusy('save');
    setError(null);
    const input = {
      ...form,
      name: form.name.trim(),
      message: form.message?.trim() ?? null,
      steps: cleanSteps(form.steps),
    };
    (rule ? updateRule(rule, input) : createRule(input)).then(onSaved, (err: unknown) => {
      setError(onError(err));
      setBusy(null);
    });
  };
  const test = (input: RuleInput) => {
    if (busy || !check(true)) return;
    const tried = toLogic(input);
    setBusy('test');
    setError(null);
    previewRule(tried)
      .then(
        (result) => {
          setTested({ logic: JSON.stringify(tried), result });
        },
        (err: unknown) => {
          setError(onError(err));
        },
      )
      .finally(() => {
        setBusy(null);
      });
  };

  return (
    <section className="settings-main ar-editor" aria-labelledby={titleId}>
      <Head id={titleId} title={rule ? tr('Дүрэм засах') : tr('Дүрэм нэмэх')} onBack={onClose} />
      <div className="ar-cols">
        <form ref={formRef} onSubmit={submit} noValidate>
          <fieldset className="ar-sec">
            <legend>{tr('Ямар үед')}</legend>
            {form.conditions.length > 1 && (
              <div className="nm-segmented" role="group" aria-label={tr('Нөхцөлүүдийг хослуулах')}>
                {(['all', 'any'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={form.match === m}
                    onClick={() => {
                      set({ match: m });
                    }}
                  >
                    {m === 'all' ? tr('Бүгд зэрэг биелэхэд') : tr('Аль нэг нь биелэхэд')}
                  </button>
                ))}
              </div>
            )}
            <ul className="ar-conds">
              {form.conditions.map((c, i) => (
                <li key={`${c.type}${String(i)}`}>
                  <div className="ar-cond__head">
                    <span className="nm-strong">{CONDITION_LABEL[c.type]}</span>
                    {form.conditions.length > 1 && (
                      <button
                        type="button"
                        className="nm-btn nm-btn--ghost nm-btn--sm"
                        aria-label={tr('«{0}» нөхцөлийг хасах', CONDITION_LABEL[c.type])}
                        onClick={() => {
                          setConditions(form.conditions.filter((_, k) => k !== i));
                        }}
                      >
                        {tr('Хасах')}
                      </button>
                    )}
                  </div>
                  <ConditionFields
                    c={c}
                    errors={c.type === 'sensor' && !sensorError(c, form.conditions) ? {} : errors}
                    zones={lists ? zoneOptions : null}
                    zoneGroups={lists?.zoneGroups ?? []}
                    sensors={lists?.sensors ?? null}
                    onChange={(next) => {
                      setCondition(i, next);
                    }}
                  />
                </li>
              ))}
            </ul>
            {unused.length > 0 && (
              <div className="ar-add">
                <span className="nm-muted">{tr('Нөхцөл нэмэх:')}</span>
                {unused.map((t) => (
                  <button
                    key={t}
                    type="button"
                    className="nm-btn nm-btn--secondary nm-btn--sm"
                    onClick={() => {
                      setConditions([...form.conditions, newCondition(t)]);
                    }}
                  >
                    {CONDITION_LABEL[t]}
                  </button>
                ))}
              </div>
            )}
            {!urgent && !offline && (
              <DurationField
                label={tr('Хэр удаан үргэлжилбэл')}
                hint={tr('0 бол шууд мэдэгдэнэ')}
                value={form.min_duration_s}
                onChange={(min_duration_s) => {
                  set({ min_duration_s });
                }}
              />
            )}
          </fieldset>

          <fieldset className="ar-sec">
            <legend>{tr('Аль машинд')}</legend>
            <div className="nm-segmented" role="group" aria-label={tr('Хамрах машин')}>
              {[true, false].map((all) => (
                <button
                  key={String(all)}
                  type="button"
                  aria-pressed={form.scope.all === all}
                  disabled={all && !allowAll}
                  title={all && !allowAll ? tr('Танд бүх машиныг харах эрх алга') : undefined}
                  onClick={() => {
                    set({ scope: { all, unit_ids: [], group_ids: [] } });
                  }}
                >
                  {all ? tr('Бүх машин') : tr('Сонгосон машин, бүлэг')}
                </button>
              ))}
            </div>
            {!form.scope.all && (
              <>
                {groupOptions.length > 0 && (
                  <PickList
                    label={tr('Бүлэг')}
                    hint={tr('Дэд бүлэг болон дараа нэмэгдэх машин ч хамаарна')}
                    options={groupOptions}
                    value={form.scope.group_ids}
                    onChange={(group_ids) => {
                      set({ scope: { ...form.scope, group_ids } });
                    }}
                  />
                )}
                <PickList
                  label={tr('Машин')}
                  options={lists ? unitOptions : null}
                  value={form.scope.unit_ids}
                  onChange={(unit_ids) => {
                    set({ scope: { ...form.scope, unit_ids } });
                  }}
                />
                {errors.scope && <span className="nm-field__error">{errors.scope}</span>}
              </>
            )}
          </fieldset>

          {!offline && (
            <fieldset className="ar-sec">
              <legend>{tr('Хэзээ')}</legend>
              <ScheduleFields
                value={form.schedule}
                error={errors.schedule}
                onChange={(schedule) => {
                  set({ schedule });
                }}
              />
            </fieldset>
          )}

          <fieldset className="ar-sec">
            <legend>{tr('Анхааруулга')}</legend>
            <Field label={tr('Дүрмийн нэр')} error={errors.name}>
              {(id, invalid) => (
                <input
                  id={id}
                  className="nm-input"
                  value={form.name}
                  maxLength={220}
                  aria-invalid={invalid}
                  onChange={(e) => {
                    set({ name: e.target.value });
                  }}
                />
              )}
            </Field>
            <MessageField
              value={form.message}
              error={messageError(form.message) ?? errors.message}
              values={sampleValues(form, sample, lists?.sensors ?? [])}
              onChange={(message) => {
                set({ message });
              }}
            />
            <StepsField
              value={form.steps}
              error={stepsError(form.steps) ?? errors.steps}
              onChange={(steps) => {
                set({ steps });
              }}
            />
            <div className="nm-field">
              <span className="nm-field__label">{tr('Түвшин')}</span>
              <div className="nm-segmented" role="group" aria-label={tr('Түвшин')}>
                {(Object.keys(SEVERITY_LABEL) as Severity[]).map((s) => (
                  <button
                    key={s}
                    type="button"
                    aria-pressed={form.severity === s}
                    onClick={() => {
                      set({ severity: s });
                    }}
                  >
                    <span className={`ar-dot is-${s}`} aria-hidden="true" />
                    {SEVERITY_LABEL[s]}
                  </button>
                ))}
              </div>
            </div>
            {urgent ? (
              <p className="nm-muted ar-note">{tr('Энэ анхааруулгыг хүлээлгэхгүй, тохиолдол бүрд мэдэгдэнэ.')}</p>
            ) : (
              <DurationField
                label={tr('Дахин мэдэгдэх завсар')}
                hint={tr('Нэг машинд анхааруулга дууссанаас хойш энэ хугацаанд давтан мэдэгдэхгүй')}
                value={form.cooldown_s}
                onChange={(cooldown_s) => {
                  set({ cooldown_s });
                }}
              />
            )}
          </fieldset>

          {error && (
            <p className="uf-dialog__error" role="alert">
              {error}
            </p>
          )}
          <div className="ar-bar">
            <button type="submit" className="nm-btn nm-btn--primary" disabled={busy !== null}>
              {busy === 'save' ? tr('Хадгалж байна…') : tr('Хадгалах')}
            </button>
            <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
              {tr('Болих')}
            </button>
          </div>
        </form>
        <PreviewPanel
          result={tested?.result ?? null}
          byGaps={offline}
          stale={tested !== null && tested.logic !== logicKey}
          busy={busy === 'test'}
          disabled={busy !== null}
          label={(x, value) => thresholdText(form, x, value, lists?.sensors ?? [])}
          onRun={() => {
            test(form);
          }}
          onThreshold={(x, value) => {
            const next = applyThreshold(form, x, value);
            setForm(next);
            test(next);
          }}
        />
      </div>
    </section>
  );
}

function Head({
  id,
  title,
  onBack,
  children,
}: {
  id: string;
  title: string;
  onBack: () => void;
  children?: ReactNode;
}) {
  return (
    <header className="ar-head">
      <button type="button" className="nm-btn nm-btn--ghost nm-btn--sm" onClick={onBack}>
        {tr('← Дүрмүүд')}
      </button>
      <h1 id={id}>{title}</h1>
      {children && <p className="nm-muted">{children}</p>}
    </header>
  );
}

function ConditionFields({
  c,
  errors,
  zones,
  zoneGroups,
  sensors,
  onChange,
}: {
  c: Condition;
  errors: Errors;
  zones: { id: string; name: string }[] | null;
  zoneGroups: readonly GeofenceGroup[];
  sensors: readonly RuleSensor[] | null;
  onChange: (c: Condition) => void;
}) {
  switch (c.type) {
    case 'speed':
      return (
        <Field label={tr('Хурдны хязгаар, {0}', speedUnit())} error={errors.speed}>
          {(id, invalid) => (
            <input
              id={id}
              type="number"
              className="nm-input nm-num ar-short"
              min={1}
              max={fromKmh(300)}
              value={Number.isNaN(c.over_kmh) ? '' : fromKmh(c.over_kmh)}
              aria-invalid={invalid}
              onChange={(e) => {
                onChange({ ...c, over_kmh: toKmh(e.target.valueAsNumber) });
              }}
            />
          )}
        </Field>
      );
    case 'geofence':
      return (
        <>
          <div className="nm-segmented" role="group" aria-label={tr('Геозонтой харьцах байдал')}>
            {(['inside', 'outside'] as const).map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={c.state === s}
                onClick={() => {
                  onChange({ ...c, state: s });
                }}
              >
                {s === 'inside' ? tr('Дотор орвол') : tr('Гадна гарвал')}
              </button>
            ))}
          </div>
          {zoneGroups.length > 0 && (
            <PickList
              label={tr('Геозоны бүлэг')}
              options={zoneGroups}
              value={c.geofence_group_ids}
              onChange={(geofence_group_ids) => {
                onChange({ ...c, geofence_group_ids });
              }}
            />
          )}
          <PickList
            label={tr('Геозон')}
            options={zones}
            max={500}
            empty={tr('Геозон алга. Эхлээд «Геозон» цэсэнд зурна уу')}
            value={c.geofence_ids}
            onChange={(geofence_ids) => {
              onChange({ ...c, geofence_ids });
            }}
          />
          {errors.geofence && <span className="nm-field__error">{errors.geofence}</span>}
        </>
      );
    case 'sensor':
      return <SensorFields c={c} error={errors.sensor} sensors={sensors} onChange={onChange} />;
    case 'stopped':
      return <p className="nm-muted ar-note">{tr('Машин нэг газар (100 м дотор) зогссон үед')}</p>;
    case 'ignition':
      return (
        <>
          <div className="nm-segmented" role="group" aria-label={tr('Асаалт')}>
            {[true, false].map((on) => (
              <button
                key={String(on)}
                type="button"
                aria-pressed={c.on === on}
                onClick={() => {
                  onChange({ ...c, on });
                }}
              >
                {on ? tr('Асаалттай') : tr('Унтраалттай')}
              </button>
            ))}
          </div>
          <p className="nm-muted ar-note">{tr('Асаалтын мэдрэгч холбоогүй машинд ажиллахгүй')}</p>
        </>
      );
    case 'moving':
      return <p className="nm-muted ar-note">{tr('Машин хөдөлсөн үед. 5 минутаас удаан зогсвол дууссанд тооцно')}</p>;
    case 'towing':
      return (
        <p className="nm-muted ar-note">
          {tr('Хөдөлгүүр унтраалттай байхад 200 м-ээс хол шилжвэл. Асаалтын утас холбоогүй машинд ажиллахгүй')}
        </p>
      );
    case 'power_cut':
      return (
        <p className="nm-muted ar-note">
          {tr(
            'Төхөөрөмж машины тэжээлээс салсан үед. Дотоод зайтай, тэжээлээ хэмждэг эсвэл дохио өгдөг төхөөрөмжид ажиллана',
          )}
        </p>
      );
    case 'gps_lost':
      return (
        <p className="nm-muted ar-note">
          {tr(
            'Төхөөрөмж мэдээлэл илгээж байгаа ч байршилгүй үед. Дулаан зогсоол, хонгил, антенн салсан үед тохиолдоно. Богино тасалдлыг алгасахын тулд 5 минутаас дээш үргэлжлэх хугацаа тавина уу. Гаражид унтраасан машинд мэдэгдэхгүй бол «Асаалт» нөхцөл нэмнэ үү',
          )}
        </p>
      );
    case 'sos':
      return <p className="nm-muted ar-note">{tr('Төхөөрөмжид SOS товч холбосон байх шаардлагатай')}</p>;
    case 'offline':
      return (
        <>
          <DurationField
            label={tr('Явж байхад')}
            hint={tr('Сүлжээгүй замд богино хугацаагаар тасрах нь хэвийн')}
            value={c.moving_min * 60}
            max={MAX_MOVING_MIN * 60}
            units={LONG_UNITS}
            onChange={(s) => {
              onChange({ ...c, moving_min: s / 60 });
            }}
          />
          <DurationField
            label={tr('Зогсож байхад')}
            hint={tr('Зарим төхөөрөмж зогсоход цөөн мэдээлэл илгээдэг')}
            value={c.stopped_min * 60}
            max={MAX_STOPPED_MIN * 60}
            units={LONG_UNITS}
            onChange={(s) => {
              onChange({ ...c, stopped_min: s / 60 });
            }}
          />
          {errors.offline && <span className="nm-field__error">{errors.offline}</span>}
        </>
      );
  }
}

const UNITS = [
  { s: 1, label: tr('секунд') },
  { s: 60, label: tr('минут') },
  { s: 3600, label: tr('цаг') },
];
const LONG_UNITS = UNITS.slice(1);
const MAX_S = 86_400;

function DurationField({
  label,
  hint,
  value,
  max = MAX_S,
  units = UNITS,
  onChange,
}: {
  label: string;
  hint: string;
  value: number;
  max?: number;
  units?: typeof UNITS;
  onChange: (s: number) => void;
}) {
  const [unit, setUnit] = useState(() => (value === 0 ? 60 : ([3600, 60].find((s) => value % s === 0) ?? 1)));
  const [text, setText] = useState(String(value / unit));
  const parsed = (raw: string, u: number): number | null => {
    const v = Number(raw);
    return raw.trim() !== '' && Number.isInteger(v) && v >= 0 && v * u <= max ? v * u : null;
  };
  const invalid = parsed(text, unit) === null;
  const apply = (raw: string, u: number) => {
    setText(raw);
    setUnit(u);
    onChange(parsed(raw, u) ?? NaN);
  };
  return (
    <Field
      label={label}
      hint={hint}
      error={invalid ? tr('Бүхэл тоо, {0} цагаас ихгүй', String(max / 3600)) : undefined}
    >
      {(id) => (
        <span className="ar-duration">
          <input
            id={id}
            type="number"
            min={0}
            className="nm-input nm-num ar-short"
            value={text}
            aria-invalid={invalid}
            onChange={(e) => {
              apply(e.target.value, unit);
            }}
          />
          <select
            className="nm-select"
            aria-label={tr('{0}: нэгж', label)}
            value={unit}
            onChange={(e) => {
              apply(text, Number(e.target.value));
            }}
          >
            {units.map((u) => (
              <option key={u.s} value={u.s}>
                {u.label}
              </option>
            ))}
          </select>
        </span>
      )}
    </Field>
  );
}

function ScheduleFields({
  value,
  error,
  onChange,
}: {
  value: Window[] | null;
  error: string | undefined;
  onChange: (v: Window[] | null) => void;
}) {
  const windows = value ?? [];
  const patch = (i: number, w: Partial<Window>) => {
    onChange(windows.map((x, k) => (k === i ? { ...x, ...w } : x)));
  };
  return (
    <>
      <div className="nm-segmented" role="group" aria-label={tr('Идэвхтэй цаг')}>
        <button
          type="button"
          aria-pressed={value === null}
          onClick={() => {
            onChange(null);
          }}
        >
          {tr('Үргэлж')}
        </button>
        <button
          type="button"
          aria-pressed={value !== null}
          onClick={() => {
            if (value === null) onChange([{ days: [1, 2, 3, 4, 5], from: '08:00', to: '18:00' }]);
          }}
        >
          {tr('Тодорхой цагт')}
        </button>
      </div>
      {windows.map((w, i) => (
        <div key={i} className="ar-window">
          <div className="ar-days" role="group" aria-label={tr('Өдөр')}>
            {DAY_LABEL.map((d, k) => (
              <button
                key={d}
                type="button"
                aria-pressed={w.days.includes(k + 1)}
                onClick={() => {
                  const day = k + 1;
                  patch(i, {
                    days: w.days.includes(day)
                      ? w.days.filter((x) => x !== day)
                      : [...w.days, day].sort((a, b) => a - b),
                  });
                }}
              >
                {d}
              </button>
            ))}
          </div>
          <span className="ar-times">
            <input
              type="time"
              className="nm-input nm-num"
              aria-label={tr('Эхлэх цаг')}
              value={w.from}
              onChange={(e) => {
                patch(i, { from: e.target.value });
              }}
            />
            –
            <input
              type="time"
              className="nm-input nm-num"
              aria-label={tr('Дуусах цаг')}
              value={w.to}
              onChange={(e) => {
                patch(i, { to: e.target.value });
              }}
            />
            {windows.length > 1 && (
              <button
                type="button"
                className="nm-btn nm-btn--ghost nm-btn--sm"
                onClick={() => {
                  onChange(windows.filter((_, k) => k !== i));
                }}
              >
                {tr('Хасах')}
              </button>
            )}
          </span>
          {w.from > w.to && w.to !== '' && (
            <span className="nm-field__hint">{tr('Дараагийн өдрийн {0} хүртэл', w.to)}</span>
          )}
          {w.from === w.to && w.from !== '' && <span className="nm-field__hint">{tr('Бүтэн 24 цаг')}</span>}
        </div>
      ))}
      {error && <span className="nm-field__error">{error}</span>}
      {value !== null && windows.length < 7 && (
        <button
          type="button"
          className="nm-btn nm-btn--secondary nm-btn--sm ar-start"
          onClick={() => {
            onChange([...windows, { days: [6, 7], from: '00:00', to: '00:00' }]);
          }}
        >
          {tr('Цаг нэмэх')}
        </button>
      )}
    </>
  );
}
