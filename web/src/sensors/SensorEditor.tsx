'use client';
// Мэдрэгч нэмэх, засах (M05, ADR-0025): таньсан мэдрэгчээс сонгох, эх параметр, бодит түүхээр шалгах, тохируулгын
// хүснэгт. График нь хадгалахаас өмнөх тохиргоогоор тооцогдоно.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ReactNode, type SyntheticEvent, useEffect, useId, useRef, useState } from 'react';
import { GeofencesError } from '@/geofences/geofence-api';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { toLogin } from '@/shell/to-login';
import { Confirm } from '@/ui/dialogs';
import { Field } from '@/ui/fields';
import { loadUnit } from '@/units/unit-form';
import { ListState } from '@/users/ListState';
import PeriodEditor from './PeriodEditor';
import {
  deleteSensor,
  type Formula,
  KIND_LABEL,
  listSensors,
  MAX_SOURCES,
  previewSensor,
  saveSensor,
  type Seen,
  SENSOR_KINDS,
  type SensorKind,
  type Series,
  suggestSensors,
  type Suggestions,
} from './sensor-api';
import {
  check,
  EMPTY,
  emptyPeriod,
  type Errors,
  fromSensor,
  fromSuggestion,
  type SensorForm,
  valueText,
} from './sensor-form';
import { HistoryChart } from './SensorCharts';

const DAY = 86_400_000;
const RANGES = [
  [1, '1 хоног'],
  [7, '7 хоног'],
  [30, '30 хоног'],
] as const;
const PREVIEW_DELAY_MS = 500;
const NO_ERRORS: Errors = { periods: [] };

type Loaded = { unit: string; tz: string; seen: Suggestions; taken: Set<string>; initial: SensorForm };

export default function SensorEditor({ unitId, sensorId }: { unitId: string; sensorId: string | null }) {
  const router = useRouter();
  const { block, handle } = useSettingsErrors();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const [version, setVersion] = useState(0);
  const [f, setF] = useState<SensorForm>(EMPTY);
  const [picked, setPicked] = useState(false);
  const [errors, setErrors] = useState<Errors>(NO_ERRORS);
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const listId = useId();
  const back = `/units/${unitId}`;

  useEffect(() => {
    let gone = false;
    Promise.all([loadUnit(unitId), listSensors(unitId), suggestSensors(unitId)]).then(
      ([unit, list, seen]) => {
        if (gone) return;
        const own = list.data.find((s) => s.id === sensorId);
        if (sensorId && !own) {
          setFailed({ text: 'Мэдрэгч олдсонгүй. Өөр хүн устгасан байж магадгүй', forbidden: false });
          return;
        }
        const initial = own ? fromSensor(own, list.timezone) : EMPTY;
        setF(initial);
        setLoaded({
          unit: unit.name,
          tz: list.timezone,
          seen,
          taken: new Set(list.data.flatMap((s) => s.sources.map((x) => x.param))),
          initial,
        });
        setFailed(null);
      },
      (err: unknown) => {
        if (gone) return;
        const status =
          err instanceof GeofencesError ? err.status : err instanceof Error && 'status' in err ? err.status : 0;
        const text = handle(err);
        if (status === 401) toLogin();
        setFailed({
          text: status === 404 ? 'Машин олдсонгүй эсвэл харах эрх танд алга' : text,
          forbidden: status === 403,
        });
      },
    );
    return () => {
      gone = true;
    };
  }, [unitId, sensorId, version, handle]);

  const dirty = loaded !== null && !saving && JSON.stringify(f) !== JSON.stringify(loaded.initial);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent): void => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
    };
  }, [dirty]);

  const set = (patch: Partial<SensorForm>): void => {
    setF((x) => ({ ...x, ...patch }));
    setErrors(NO_ERRORS);
    setSaveError('');
  };
  const setSource = (i: number, patch: Partial<SensorForm['sources'][number]>): void => {
    set({ sources: f.sources.map((s, k) => (k === i ? { ...s, ...patch } : s)) });
  };
  const submit = async (e: SyntheticEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    if (!loaded || saving) return;
    const form = e.currentTarget;
    const r = check(f, loaded.tz);
    setErrors(r.errors);
    if (!r.ok) {
      requestAnimationFrame(() => form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    setSaving(true);
    try {
      await saveSensor(unitId, sensorId, r.body);
      router.push(back);
      router.refresh();
    } catch (err) {
      setSaveError(handle(err));
      setSaving(false);
    }
  };

  const ready = !block && !failed && loaded !== null;
  const invalid = Boolean(errors.name ?? errors.sources) || errors.periods.some((p) => Object.keys(p).length > 0);
  const offers = loaded?.seen.suggestions.filter((s) => !s.sources.some((x) => loaded.taken.has(x.param))) ?? [];
  const seenOf = (param: string): Seen | undefined => loaded?.seen.params.find((p) => p.param === param.trim());
  const sources = f.sources.map((s) => seenOf(s.param)).filter((s) => s !== undefined);
  const flat = sources.length > 0 && sources.every((s) => s.min === s.max);

  return (
    <form className="unit-form" onSubmit={(e) => void submit(e)} noValidate aria-label="Мэдрэгч">
      <div className="nm-pagehead">
        <h1>
          <span className="nm-crumbs" aria-label="Зам">
            <Link href="/units">Машинууд</Link>
            <span aria-hidden="true">/</span>
            {loaded && (
              <>
                <Link href={back}>{loaded.unit}</Link>
                <span aria-hidden="true">/</span>
              </>
            )}
          </span>{' '}
          {sensorId ? loaded?.initial.name || 'Мэдрэгч' : 'Мэдрэгч нэмэх'}
        </h1>
      </div>
      <div className="unit-form__wrap">
        {!ready ? (
          <div className="unit-form__msg">
            <ListState
              block={block}
              loading={loaded === null}
              failed={failed}
              forbidden="Мэдрэгч тохируулахад машин тохируулах эрх хэрэгтэй"
              retry={() => {
                setFailed(null);
                setVersion((n) => n + 1);
              }}
            />
          </div>
        ) : (
          <div className="unit-form__sheet">
            {!sensorId && (
              <Section
                title="Таньсан мэдрэгч"
                text="Сүүлийн 7 хоногийн өгөгдлөөс. Сонгоход доорх талбарууд бөглөгдөнө."
              >
                {offers.length === 0 ? (
                  <p>
                    {loaded.seen.last_message_at
                      ? 'Шинээр таньсан мэдрэгч алга. Параметрийг доороос өөрөө сонгоно уу.'
                      : 'Энэ машинаас мэдээлэл ирээгүй байна. Төхөөрөмж холбогдсоны дараа энд санал гарна.'}
                  </p>
                ) : (
                  <ul className="sn-offers">
                    {offers.map((s) => {
                      const src = s.sources[0];
                      const got = src && seenOf(src.param);
                      const on = picked && f.sources[0]?.param === src?.param;
                      return (
                        <li key={s.name}>
                          <button
                            type="button"
                            aria-pressed={on}
                            onClick={() => {
                              setPicked(true);
                              set(fromSuggestion(s));
                            }}
                          >
                            <b>{s.name}</b>
                            <span className="sn-offers__param">{src?.param}</span>
                            <span className="nm-num">{src && got ? valueText(got.last * src.factor, s) : ''}</span>
                            {got && got.min === got.max && <span className="sn-flat">Утга өөрчлөгдөөгүй</span>}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Section>
            )}

            <Section title="Үндсэн мэдээлэл" text="Энэ нэр, нэгжээр харагдана.">
              <div className="nm-formgrid">
                <Field label="Нэр" error={errors.name} wide>
                  {(id, err) => (
                    <input
                      id={id}
                      className="nm-input"
                      value={f.name}
                      maxLength={60}
                      aria-invalid={err}
                      onChange={(e) => {
                        set({ name: e.target.value });
                      }}
                    />
                  )}
                </Field>
                <Field label="Төрөл">
                  {(id) => (
                    <select
                      id={id}
                      className="nm-select"
                      value={f.kind}
                      onChange={(e) => {
                        const kind = e.target.value as SensorKind;
                        set(kind === 'digital' ? { kind, unit: '' } : { kind });
                      }}
                    >
                      {SENSOR_KINDS.map((k) => (
                        <option key={k} value={k}>
                          {KIND_LABEL[k]}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
                {f.kind !== 'digital' && (
                  <Field label="Хэмжих нэгж" optional hint="л, В, °C, км">
                    {(id) => (
                      <input
                        id={id}
                        className="nm-input"
                        value={f.unit}
                        maxLength={16}
                        onChange={(e) => {
                          set({ unit: e.target.value });
                        }}
                      />
                    )}
                  </Field>
                )}
              </div>
              <label className="sn-check">
                <input
                  type="checkbox"
                  className="nm-check"
                  checked={f.show}
                  onChange={(e) => {
                    set({ show: e.target.checked });
                  }}
                />
                <span>
                  Газрын зургийн самбарт харуулах
                  <small>Машин сонгоход сүүлийн утга, хэмжсэн хугацаа гарна</small>
                </span>
              </label>
            </Section>

            <Section
              title="Өгөгдлийн эх"
              text="Төхөөрөмж ижил хэмжилтийг өөр нэрээр илгээдэг бол нэмж бичнэ: бичлэг бүрээс дээрээс нь эхэлж олдсоныг авна."
            >
              <datalist id={listId}>
                {loaded.seen.params.map((p) => (
                  <option key={p.param} value={p.param}>
                    {`сүүлд ${valueText(p.last, { kind: 'custom', unit: '' })}`}
                  </option>
                ))}
              </datalist>
              <div className="sn-sources">
                <span className="nm-field__label">Параметр</span>
                <span className="nm-field__label">Үржүүлэгч</span>
                <span className="nm-field__label">Сүүлийн утга</span>
                <span />
                {f.sources.map((s, i) => {
                  const got = seenOf(s.param);
                  return (
                    <div key={i} className="sn-sources__row">
                      <input
                        className="nm-input"
                        aria-label={`Параметр ${String(i + 1)}`}
                        list={listId}
                        value={s.param}
                        maxLength={128}
                        spellCheck={false}
                        aria-invalid={Boolean(errors.sources)}
                        onChange={(e) => {
                          setSource(i, { param: e.target.value });
                        }}
                      />
                      <input
                        className="nm-input nm-num"
                        aria-label={`Үржүүлэгч ${String(i + 1)}`}
                        inputMode="decimal"
                        value={s.factor}
                        aria-invalid={Boolean(errors.sources)}
                        onChange={(e) => {
                          setSource(i, { factor: e.target.value });
                        }}
                      />
                      <span className="nm-num">
                        {got ? (
                          valueText(got.last, { kind: 'custom', unit: '' })
                        ) : (
                          <span className="nm-muted">{s.param.trim() ? 'Ирээгүй' : '–'}</span>
                        )}
                      </span>
                      {f.sources.length > 1 ? (
                        <button
                          type="button"
                          className="nm-btn nm-btn--ghost nm-btn--sm"
                          aria-label={`Параметр ${String(i + 1)}-ийг хасах`}
                          onClick={() => {
                            set({ sources: f.sources.filter((_, k) => k !== i) });
                          }}
                        >
                          Хасах
                        </button>
                      ) : (
                        <span />
                      )}
                    </div>
                  );
                })}
              </div>
              {errors.sources && <span className="nm-field__error">{errors.sources}</span>}
              {f.sources.length < MAX_SOURCES && (
                <button
                  type="button"
                  className="nm-btn nm-btn--ghost nm-btn--sm"
                  onClick={() => {
                    set({ sources: [...f.sources, { param: '', factor: '1' }] });
                  }}
                >
                  Өөр нэр нэмэх
                </button>
              )}
              {flat && (
                <p className="sn-warn" role="status">
                  7 хоногт утга нэг ч удаа өөрчлөгдөөгүй. Мэдрэгч холбогдоогүй байж магадгүй.
                </p>
              )}
              <label className="sn-check">
                <input
                  type="checkbox"
                  className="nm-check"
                  checked={f.only_ignition_on}
                  onChange={(e) => {
                    set({ only_ignition_on: e.target.checked });
                  }}
                />
                <span>
                  Асаалттай үеийн утгыг л авах
                  <small>Унтраахад мэдрэгч тэжээлгүй болж 0 илгээдэг бол тэмдэглэнэ</small>
                </span>
              </label>
            </Section>

            <Section
              title="Шалгах"
              text="Доорх тохируулгыг ирсэн өгөгдөлд хэрэглэсэн дүн. Хадгалахаас өмнө шинэчлэгдэнэ."
            >
              <Preview unitId={unitId} f={f} tz={loaded.tz} last={loaded.seen.last_message_at} explain={handle} />
            </Section>

            <Section
              title="Тохируулга"
              text="Мэдрэгчийн утгыг бодит хэмжээ болгох хүснэгт. Хүчдэл, температур шиг шууд хэмждэг мэдрэгчид хоосон орхино."
            >
              {f.periods.map((p, i) => (
                <PeriodEditor
                  key={i}
                  index={i}
                  many={f.periods.length > 1}
                  value={p}
                  unit={f.unit}
                  errors={errors.periods[i] ?? {}}
                  onChange={(next) => {
                    set({ periods: f.periods.map((x, k) => (k === i ? next : x)) });
                  }}
                  onRemove={() => {
                    set({ periods: f.periods.filter((_, k) => k !== i) });
                  }}
                />
              ))}
              {f.periods.length < 20 && (
                <div className="sn-renew">
                  <button
                    type="button"
                    className="nm-btn nm-btn--secondary"
                    onClick={() => {
                      set({ periods: [...f.periods, emptyPeriod()] });
                    }}
                  >
                    Мэдрэгч эсвэл сав солигдсон
                  </button>
                  <span className="nm-muted">
                    Сольсон өдрөөс шинэ хүснэгт үйлчилнэ. Алдаа засах бол дээрх хүснэгтээ засна: өнгөрсөн график ч
                    засагдана.
                  </span>
                </div>
              )}
            </Section>

            {sensorId && (
              <Section title="Устгах" text="Төхөөрөмжөөс ирсэн түүхий өгөгдөл хэвээр үлдэнэ.">
                <div className="unit-form__retire">
                  <button
                    type="button"
                    className="nm-btn nm-btn--secondary"
                    onClick={() => {
                      setRemoving(true);
                    }}
                  >
                    Мэдрэгч устгах
                  </button>
                </div>
              </Section>
            )}
          </div>
        )}
      </div>
      {removing && sensorId && loaded && (
        <Confirm
          title={`«${loaded.initial.name}» мэдрэгчийг устгах уу?`}
          text="Нэр, тохируулгын хүснэгт устана. Түүхий өгөгдөл үлдэх тул дахин нэмбэл график нь буцаж харагдана."
          action="Устгах"
          run={() => deleteSensor(unitId, sensorId)}
          onDone={() => {
            router.push(back);
            router.refresh();
          }}
          onClose={() => {
            setRemoving(false);
          }}
          onError={handle}
        />
      )}
      <div className="nm-formbar">
        {(saveError || invalid) && (
          <span className="nm-field__error unit-form__barmsg" role="alert">
            {saveError || 'Улаанаар тэмдэглэсэн талбаруудыг засна уу'}
          </span>
        )}
        <Link href={back} className="nm-btn nm-btn--secondary">
          Цуцлах
        </Link>
        <button type="submit" className="nm-btn nm-btn--primary" disabled={!ready || saving}>
          {saving ? 'Хадгалж байна…' : sensorId ? 'Хадгалах' : 'Мэдрэгч нэмэх'}
        </button>
      </div>
    </form>
  );
}

function Section({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <section className="nm-formsec">
      <div>
        <h2>{title}</h2>
        <p>{text}</p>
      </div>
      <div className="sn-sec">{children}</div>
    </section>
  );
}

/** Бичиж дуусмагц бодит түүхээр дахин тооцно; буруу утгатай үед өмнөх график хэвээр. */
function Preview({
  unitId,
  f,
  tz,
  last,
  explain,
}: {
  unitId: string;
  f: SensorForm;
  tz: string;
  last: string | null;
  explain: (err: unknown) => string;
}) {
  const [days, setDays] = useState<number>(7);
  const [shown, setShown] = useState<{ key: string; from: number; to: number; series: Series } | null>(null);
  const [error, setError] = useState('');
  const run = useRef(0);
  const r = check({ ...f, name: f.name || '-' }, tz);
  const formula: Formula | null = r.ok
    ? { sources: r.body.sources, only_ignition_on: r.body.only_ignition_on, calibrations: r.body.calibrations }
    : null;
  // Нэр, нэгж солиход дахин тооцохгүй.
  const key = formula && last ? JSON.stringify([formula, days, last]) : '';

  useEffect(() => {
    run.current += 1;
    if (!key) return;
    const mine = run.current;
    const timer = setTimeout(() => {
      const [body, span, end] = JSON.parse(key) as [Formula, number, string];
      const to = Date.parse(end) + 1000;
      const from = to - span * DAY;
      const window = { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
      previewSensor(unitId, { ...body, ...window, points: 600 }).then(
        (series) => {
          if (mine !== run.current) return;
          setShown({ key, from, to, series });
          setError('');
        },
        (err: unknown) => {
          if (mine === run.current) setError(explain(err));
        },
      );
    }, PREVIEW_DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [key, unitId, explain]);

  if (!last) return <p>Энэ машинаас мэдээлэл ирээгүй тул шалгах өгөгдөл алга.</p>;
  if (!f.sources[0]?.param.trim()) return <p className="nm-muted">Параметр сонгоход график гарна.</p>;
  const data = shown?.series.data.map((d) => ({ t: Date.parse(d.time), min: d.min, max: d.max, last: d.last })) ?? [];
  const s = shown?.series;
  return (
    <div className="sn-preview" aria-busy={key !== '' && shown?.key !== key}>
      <div className="sn-preview__bar">
        <div className="nm-segmented" role="group" aria-label="Хугацаа">
          {RANGES.map(([d, label]) => (
            <button
              key={d}
              type="button"
              aria-pressed={days === d}
              onClick={() => {
                setDays(d);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {s && data.length > 0 && (
          <span className="sn-preview__sum">
            Бага <b>{valueText(Math.min(...data.map((d) => d.min)), f)}</b> Их{' '}
            <b>{valueText(Math.max(...data.map((d) => d.max)), f)}</b>
          </span>
        )}
      </div>
      {error ? (
        <p className="nm-field__error" role="alert">
          {error}
        </p>
      ) : !shown ? (
        <p className="nm-muted" role="status">
          {key ? 'Тооцож байна…' : 'Улаанаар тэмдэглэсэн талбарыг засмагц график гарна.'}
        </p>
      ) : data.length === 0 ? (
        <p role="status">
          {shown.series.records > 0
            ? 'Бүх бичлэг хасагдлаа. Утгын хүрээ, асаалтын сонголтоо шалгана уу.'
            : 'Энэ хугацаанд параметр ирээгүй.'}
        </p>
      ) : (
        <HistoryChart data={data} from={shown.from} to={shown.to} tz={tz} kind={f.kind} unit={f.unit.trim()} />
      )}
      {s && s.records > 0 && (
        <p className="nm-muted">
          {s.records.toLocaleString('en-US').replaceAll(',', '\u00a0')} бичлэг
          {s.excluded > 0 && `, үүнээс ${s.excluded.toLocaleString('en-US').replaceAll(',', '\u00a0')} нь хасагдсан`}
        </p>
      )}
    </div>
  );
}
