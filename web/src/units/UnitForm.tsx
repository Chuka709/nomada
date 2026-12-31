'use client';
// Машин бүртгэх/засах (M06, дизайн систем: ScreenUnitForm + IconPicker). Хэсгүүд: үндсэн мэдээлэл (газрын зураг
// дээрх харагдацын урьдчилсан зурагтай), үзүүлэлт, нэмэлт талбар. Төхөөрөмж нь маягтаас тусдаа, шууд хадгалагдана.
import { localeTag, t } from '@/i18n/t';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  type CSSProperties,
  type ReactNode,
  type SyntheticEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { getBilling, perUnit } from '@/billing/billing-api';
import { money } from '@/billing/module-text';
import UnitSensors from '@/sensors/UnitSensors';
import { toLogin } from '@/shell/to-login';
import { UnitBadge } from '@/ui/UnitBadge';
import { CustomInput } from '@/ui/CustomInput';
import { Field } from '@/ui/fields';
import { UnitIcon } from '@/ui/UnitIcon';
import { isUnitIconKey, UNIT_COLORS, UNIT_ICON_CATEGORIES, UNIT_ICONS } from '@/ui/unit-visuals';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { Confirm } from '@/ui/dialogs';
import { ARCHIVE_TEXT, archiveUnit, canDelete, DELETE_TEXT, deleteUnit } from './archive-api';
import { Photos } from '@/places/Photos';
import UnitDevice from './UnitDevice';
import { buildTree, type Group, listGroups } from './groups-api';
import { TagInput } from './TagInput';
import type { TagCount } from './tags';
import { loadTags } from './tags-api';
import { defaultIcon } from './unit-info';
import UnitDocuments from './UnitDocuments';
import {
  diffPayload,
  EMPTY,
  type Errors,
  type FormValues,
  FUEL_TYPES,
  fromUnit,
  loadUnit,
  MAX_GROUPS,
  saveUnit,
  toPayload,
  UNIT_TYPES,
  UnitSaveError,
} from './unit-form';
import { type FieldDef, FUEL_LABEL, loadFieldDefs } from './units-list';

type Loaded = {
  values: FormValues;
  initial: Record<string, unknown> | null;
  defs: FieldDef[];
  groups: Group[] | null;
  tags: TagCount[];
  deletable: boolean;
};

export default function UnitForm({ unitId }: { unitId: string | null }) {
  const router = useRouter();
  // Засаж дуусаад машиныхаа хуудас руу буцна.
  const back = unitId ? `/units/${unitId}` : '/units';
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [v, setV] = useState<FormValues>(EMPTY);
  const [errors, setErrors] = useState<Errors>({});
  const [fatal, setFatal] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [extra, setExtra] = useState<number | null>(null);
  useEffect(() => {
    if (unitId !== null) return;
    let gone = false;
    // Төлбөр харах эрхгүй бол зөвхөн дүрмийг хэлнэ.
    getBilling().then(
      (o) => {
        if (!gone) setExtra(perUnit(o));
      },
      () => undefined,
    );
    return () => {
      gone = true;
    };
  }, [unitId]);
  const [asking, setAsking] = useState<'archive' | 'delete' | null>(null);
  const { handle } = useSettingsErrors();

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      unitId ? loadUnit(unitId) : Promise.resolve(null),
      loadFieldDefs(),
      listGroups().catch(() => null),
      loadTags(),
    ])
      .then(([unit, defs, groups, tags]) => {
        if (cancelled) return;
        const values = unit ? fromUnit(unit, defs) : { ...EMPTY, custom: {}, groups: [] };
        // Харагдахгүй бүлгийн гишүүнчлэлийг маягтад оруулахгүй (API хэвээр үлдээнэ). Бүлэг ачаалж чадаагүй бол
        // бүлгийг хэвээр нь үлдээнэ — анхны утгатай ижил тул илгээгдэхгүй, бусад талбарыг засаж болно.
        if (groups) {
          const visible = new Set(groups.map((g) => g.id));
          values.groups = values.groups.filter((g) => visible.has(g));
        }
        const base = unit ? toPayload(values, defs, true) : null;
        setLoaded({
          values,
          initial: base?.ok ? base.body : null,
          defs,
          groups,
          tags,
          deletable: canDelete(unit?.created_at, Date.now()),
        });
        setV(values);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof UnitSaveError && err.status === 401) {
          toLogin();
          return;
        }
        setFatal(
          err instanceof UnitSaveError && err.status === 404
            ? t('Машин олдсонгүй эсвэл харах эрх танд алга')
            : err instanceof Error
              ? err.message
              : t('Ачаалж чадсангүй'),
        );
      });
    return () => {
      cancelled = true;
    };
  }, [unitId]);

  const set = <K extends keyof FormValues>(k: K, value: FormValues[K]): void => {
    setV((prev) => ({ ...prev, [k]: value }));
    setErrors((prev) => ({ ...prev, [k]: undefined }));
  };
  const setCustom = (key: string, value: string): void => {
    setV((prev) => ({ ...prev, custom: { ...prev.custom, [key]: value } }));
    setErrors((prev) => ({ ...prev, [`custom.${key}`]: undefined }));
  };

  const submit = async (e: SyntheticEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    if (!loaded || saving) return;
    const p = toPayload(v, loaded.defs);
    if (!p.ok) {
      setErrors(p.errors);
      return;
    }
    const body = diffPayload(p.body, loaded.initial);
    if (!body) {
      router.push(back);
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      await saveUnit(unitId, body);
      router.push(back);
      router.refresh();
    } catch (err) {
      if (err instanceof UnitSaveError && err.status === 401) {
        toLogin();
        return;
      }
      setSaveError(err instanceof Error ? err.message : t('Хадгалж чадсангүй'));
      setSaving(false);
    }
  };

  const title = unitId ? t('Машин засах') : t('Машин бүртгэх');
  const shownIcon = v.icon || defaultIcon(v.type);

  return (
    <form className="unit-form" onSubmit={(e) => void submit(e)} noValidate aria-label={title}>
      <div className="nm-pagehead">
        <h1>
          <span className="nm-crumbs" aria-label={t('Зам#хуудас')}>
            <Link href="/units">{t('Машинууд')}</Link>
            <span aria-hidden="true">/</span>
            {unitId && loaded && (
              <>
                <Link href={back}>{loaded.values.name}</Link>
                <span aria-hidden="true">/</span>
              </>
            )}
          </span>{' '}
          {title}
        </h1>
      </div>

      <div className="unit-form__wrap">
        {fatal ? (
          <div className="nm-notice nm-notice--danger unit-form__msg" role="alert">
            <div>
              <div className="nm-notice__title">{t('Нээж чадсангүй')}</div>
              {fatal}
            </div>
          </div>
        ) : !loaded ? (
          <p className="nm-muted unit-form__msg" role="status">
            {t('Ачаалж байна…')}
          </p>
        ) : (
          <div className="unit-form__sheet">
            <Section
              title={t('Үндсэн мэдээлэл')}
              text={t('Диспетчер газрын зураг, жагсаалтаас машинаа шууд танихуйц.')}
            >
              <figure className="unit-form__preview" aria-label={t('Газрын зураг дээр ингэж харагдана')}>
                <UnitBadge icon={shownIcon} color={v.color || null} size="lg" />
                <figcaption>
                  <b>{v.name.trim() || t('Машины нэр')}</b>
                  <span className="nm-muted">{t('Газрын зураг дээр ингэж харагдана')}</span>
                </figcaption>
              </figure>
              <div className="nm-formgrid">
                <Field
                  label={t('Нэр')}
                  error={errors.name}
                  wide
                  hint={t('Богино, танигдахуйц: «Экскаватор 3», «Ачааны 12»')}
                >
                  {(id, err) => (
                    <input
                      id={id}
                      className="nm-input"
                      value={v.name}
                      maxLength={200}
                      required
                      autoFocus={!unitId}
                      aria-invalid={err}
                      onChange={(e) => {
                        set('name', e.target.value);
                      }}
                    />
                  )}
                </Field>
                <Field label={t('Төрөл')} hint={t('Тайлан, хурдны дүрэмд ашиглана')}>
                  {(id) => (
                    <select
                      id={id}
                      className="nm-select"
                      value={v.type}
                      onChange={(e) => {
                        set('type', e.target.value);
                      }}
                    >
                      {UNIT_TYPES.map(([k, l]) => (
                        <option key={k} value={k}>
                          {l}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
                <IconField
                  value={v.icon}
                  fallback={defaultIcon(v.type)}
                  onChange={(k) => {
                    set('icon', k);
                  }}
                />
                <ColorField
                  value={v.color}
                  onChange={(k) => {
                    set('color', k);
                  }}
                />
                <Field label={t('Улсын дугаар')} optional error={errors.plate_number}>
                  {(id, err) => (
                    <input
                      id={id}
                      className="nm-input nm-num"
                      value={v.plate_number}
                      maxLength={20}
                      aria-invalid={err}
                      onChange={(e) => {
                        set('plate_number', e.target.value);
                      }}
                    />
                  )}
                </Field>
                <Field
                  label={t('Асаалтын мэдрэгч')}
                  hint={
                    v.ignition_sensor === 'none'
                      ? t('Асаалтын мэдээг үл тоож, хөдөлгөөнөөр аялал, зогсолтыг тооцно')
                      : t('Төхөөрөмжийн асаалтын утас холбогдсон')
                  }
                >
                  {(id) => (
                    <select
                      id={id}
                      className="nm-select"
                      value={v.ignition_sensor}
                      onChange={(e) => {
                        set('ignition_sensor', e.target.value === 'none' ? 'none' : 'connected');
                      }}
                    >
                      <option value="connected">{t('Холбогдсон')}</option>
                      <option value="none">{t('Холбогдоогүй')}</option>
                    </select>
                  )}
                </Field>
              </div>
            </Section>

            {unitId ? (
              <Section
                title={t('GPS төхөөрөмж')}
                text={t('Өөрчлөлт шууд хүчинтэй болно, доорх «Хадгалах»-ыг хүлээхгүй.')}
              >
                <UnitDevice unitId={unitId} />
              </Section>
            ) : null}
            {unitId ? (
              <Section
                title={t('Мэдрэгч#олон')}
                text={t('Түлш, хүчдэл, температур зэрэг төхөөрөмжийн илгээдэг хэмжилт.')}
              >
                <UnitSensors unitId={unitId} />
              </Section>
            ) : null}

            <Section
              title={t('Аялал, зогсолт')}
              text={t(
                'Тайлан, замын түүх энэ босгоор аяллыг таслана. Өөрчилбөл өнгөрсөн өдрүүдийн шинэ тайланд ч үйлчилнэ; бэлэн болсон тайлан хэвээр.',
              )}
            >
              <div className="nm-formgrid">
                <NumberField
                  label={t('Зогсолтын доод хугацаа')}
                  unit={t('минут')}
                  value={v.stop_min_minutes}
                  error={errors.stop_min_minutes}
                  hint={t(
                    'Үүнээс удаан зогсвол аялал дуусна. Ердийн утга 5; ачих, буулгах зогсоолыг аялалд үлдээх бол ихэсгэнэ',
                  )}
                  onChange={(x) => {
                    set('stop_min_minutes', x);
                  }}
                />
                <NumberField
                  label={t('Хөдөлгөөнгүй гэж үзэх хурд')}
                  unit={t('км/ц-ээс бага')}
                  value={v.stop_speed_kmh}
                  error={errors.stop_speed_kmh}
                  hint={t('Ердийн утга 3. Удаан явдаг техникт 1, зогсож байхдаа хурд үзүүлдэг төхөөрөмжид 5–8')}
                  onChange={(x) => {
                    set('stop_speed_kmh', x);
                  }}
                />
              </div>
            </Section>

            <Section title={t('Үзүүлэлт')} text={t('Тайлан, засвар үйлчилгээ, түлшний тооцоонд.')}>
              <div className="nm-formgrid">
                <TextField label={t('Марк')} k="make" v={v} errors={errors} set={set} max={64} />
                <TextField label={t('Загвар')} k="model" v={v} errors={errors} set={set} max={64} />
                <TextField label={t('Үйлдвэрлэсэн он')} k="year" v={v} errors={errors} set={set} numeric />
                <Field label={t('Түлш')} optional>
                  {(id) => (
                    <select
                      id={id}
                      className="nm-select"
                      value={v.fuel_type}
                      onChange={(e) => {
                        set('fuel_type', e.target.value);
                      }}
                    >
                      <option value="">—</option>
                      {FUEL_TYPES.map((f) => (
                        <option key={f} value={f}>
                          {FUEL_LABEL[f] ?? f}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
                <TextField
                  label={t('VIN / арлын дугаар')}
                  k="vin"
                  v={v}
                  errors={errors}
                  set={set}
                  max={17}
                  mono
                  hint={t('17 тэмдэгт')}
                />
                <Field label={t('Даац')} optional error={errors.capacity_t}>
                  {(id, err) => (
                    <span className="unit-form__unit">
                      <input
                        id={id}
                        className="nm-input nm-num"
                        inputMode="decimal"
                        value={v.capacity_t}
                        aria-invalid={err}
                        onChange={(e) => {
                          set('capacity_t', e.target.value);
                        }}
                      />
                      <span>{t('тн')}</span>
                    </span>
                  )}
                </Field>
              </div>
            </Section>

            <Section title={t('Бүлэг')} text={t('Хэрэглэгчийн эрх, шүүлтүүр, тайланд. Хэд хэдэн бүлэгт оруулж болно.')}>
              {loaded.groups === null ? (
                <p className="nm-field__error" role="status">
                  {t(
                    'Бүлгийн жагсаалтыг ачаалж чадсангүй — бүлэг өөрчлөгдөхгүй. Бусад талбарыг хадгалж болно; бүлгийг хуудсыг дахин ачаалж засна.',
                  )}
                </p>
              ) : (
                <GroupPicker
                  groups={loaded.groups}
                  value={v.groups}
                  error={errors.groups}
                  onChange={(g) => {
                    set('groups', g);
                  }}
                />
              )}
            </Section>

            <Section
              title={t('Шошго')}
              text={t('Жагсаалт, газрын зургийг шүүхэд. Бүлгээс ялгаатай нь эрхэд нөлөөлөхгүй.')}
            >
              <div className="nm-field">
                <label className="nm-sr" htmlFor="unit-tags">
                  {t('Шошго')}
                </label>
                <TagInput
                  id="unit-tags"
                  value={v.tags}
                  known={loaded.tags}
                  onChange={(x) => {
                    set('tags', x);
                  }}
                />
              </div>
            </Section>

            {loaded.defs.length > 0 ? (
              <Section title={t('Нэмэлт талбар')} text={t('Танай байгууллагын тодорхойлсон талбарууд.')}>
                <div className="nm-formgrid">
                  {loaded.defs.map((d) => (
                    <CustomInput
                      key={d.key}
                      def={d}
                      value={v.custom[d.key] ?? ''}
                      error={errors[`custom.${d.key}`]}
                      onChange={(x) => {
                        setCustom(d.key, x);
                      }}
                    />
                  ))}
                </div>
              </Section>
            ) : null}

            {unitId ? (
              <Section
                title={t('Баримт бичиг')}
                text={t('Дуусахаас 30, 7 хоногийн өмнө болон хэтрэхэд и-мэйлээр сануулна.')}
              >
                <UnitDocuments unit={{ id: unitId, name: loaded.values.name }} />
              </Section>
            ) : null}

            {unitId ? (
              <Section
                title={t('Зураг')}
                text={t(
                  'Гаднаас нь танихад: урд тал, ачааны тэвш, гэмтэл. Газрын зураг дээрх машины самбарт харагдана.',
                )}
              >
                <Photos kind="units" id={unitId} name={loaded.values.name} canEdit />
              </Section>
            ) : null}

            {unitId ? (
              <Section title={t('Ижил машинууд')} text={t('Марк, он, даац зэргийг бусад машинд дахин бичихгүй.')}>
                <Link href={`/units/${unitId}/copy`} className="nm-btn nm-btn--secondary">
                  {t('Тохиргоог хуулах')}
                </Link>
              </Section>
            ) : null}

            {unitId ? (
              <Section
                title={t('Ашиглахаа болих')}
                text={
                  loaded.deletable
                    ? t('Буруу нэмсэн бол 24 цагийн дотор устгана: төлбөрт орохгүй.')
                    : t('Архивласан машин дараа сараас төлбөрт орохгүй. Түүх нь хадгалагдана.')
                }
              >
                <div className="unit-form__retire">
                  <button
                    type="button"
                    className="nm-btn nm-btn--secondary"
                    onClick={() => {
                      setAsking('archive');
                    }}
                  >
                    {t('Архивлах')}
                  </button>
                  {loaded.deletable && (
                    <button
                      type="button"
                      className="nm-btn nm-btn--secondary"
                      onClick={() => {
                        setAsking('delete');
                      }}
                    >
                      {t('Устгах')}
                    </button>
                  )}
                </div>
              </Section>
            ) : null}
          </div>
        )}
      </div>
      {unitId && loaded && asking && (
        <Confirm
          title={
            asking === 'archive'
              ? t('«{0}» архивлах уу?', loaded.values.name)
              : t('«{0}» устгах уу?', loaded.values.name)
          }
          text={asking === 'archive' ? ARCHIVE_TEXT : DELETE_TEXT}
          action={asking === 'archive' ? t('Архивлах') : t('Устгах')}
          run={() => (asking === 'archive' ? archiveUnit(unitId) : deleteUnit(unitId))}
          onDone={() => {
            router.push('/units');
            router.refresh();
          }}
          onClose={() => {
            setAsking(null);
          }}
          onError={handle}
        />
      )}

      <div className="nm-formbar">
        {unitId === null && !saveError && !Object.values(errors).some(Boolean) && (
          <span className="nm-muted unit-form__barmsg">
            {t('Нэмсэн сар бүтнээр бодогдоно{0}', extra ? t(': сард +{0}, НӨАТ-гүй', money(extra)) : '')}
          </span>
        )}
        {saveError ? (
          <span className="nm-field__error unit-form__barmsg" role="alert">
            {saveError}
          </span>
        ) : Object.values(errors).some(Boolean) ? (
          <span className="nm-field__error unit-form__barmsg" role="alert">
            {t('Улаанаар тэмдэглэсэн талбаруудыг засна уу')}
          </span>
        ) : null}
        <Link href={back} className="nm-btn nm-btn--secondary">
          {t('Цуцлах')}
        </Link>
        <button type="submit" className="nm-btn nm-btn--primary" disabled={!loaded || saving}>
          {saving ? t('Хадгалж байна…') : unitId ? t('Хадгалах') : t('Машин бүртгэх')}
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
      <div>{children}</div>
    </section>
  );
}

type TextKey = 'make' | 'model' | 'year' | 'vin';
function TextField({
  label,
  k,
  v,
  errors,
  set,
  max,
  numeric,
  mono,
  hint,
}: {
  label: string;
  k: TextKey;
  v: FormValues;
  errors: Errors;
  set: (k: TextKey, value: string) => void;
  max?: number;
  numeric?: boolean;
  mono?: boolean;
  hint?: string | undefined;
}) {
  return (
    <Field label={label} optional error={errors[k]} hint={hint}>
      {(id, err) => (
        <input
          id={id}
          className={`nm-input${numeric ? ' nm-num' : ''}${mono ? ' nm-mono' : ''}`}
          value={v[k]}
          maxLength={max}
          inputMode={numeric ? 'numeric' : undefined}
          aria-invalid={err}
          onChange={(e) => {
            set(k, e.target.value);
          }}
        />
      )}
    </Field>
  );
}

function NumberField({
  label,
  unit,
  value,
  error,
  hint,
  onChange,
}: {
  label: string;
  unit: string;
  value: string;
  error: string | undefined;
  hint: string;
  onChange: (v: string) => void;
}) {
  return (
    <Field label={label} error={error} hint={hint}>
      {(id, err) => (
        <span className="unit-form__unit">
          <input
            id={id}
            className="nm-input nm-num"
            inputMode="numeric"
            maxLength={3}
            value={value}
            aria-invalid={err}
            onChange={(e) => {
              onChange(e.target.value);
            }}
          />
          <span>{unit}</span>
        </span>
      )}
    </Field>
  );
}

/** Icon сонгогч (дизайн систем: IconPicker): хайлт, ангиллаар, Esc/гадна дарахад хаагдана. */
function IconField({ value, fallback, onChange }: { value: string; fallback: string; onChange: (k: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const labelId = useId();
  const shown = value && isUnitIconKey(value) ? value : fallback;
  const label = isUnitIconKey(shown) ? UNIT_ICONS[shown].label : shown;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const groups = useMemo(() => {
    const f = q.trim().toLocaleLowerCase(localeTag());
    return UNIT_ICON_CATEGORIES.map((c) => ({
      ...c,
      icons: c.icons.filter(
        (k) =>
          !f ||
          UNIT_ICONS[k].label.toLocaleLowerCase(localeTag()).includes(f) ||
          k.includes(f) ||
          c.label.toLocaleLowerCase(localeTag()).includes(f),
      ),
    })).filter((c) => c.icons.length > 0);
  }, [q]);

  return (
    <div className="nm-field unit-form__iconfield" ref={root}>
      <span className="nm-field__label" id={labelId}>
        {t('Газрын зураг дээрх icon')}
      </span>
      <button
        type="button"
        className="nm-iconselect"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-labelledby={`${labelId} ${labelId}-v`}
        onClick={() => {
          setOpen((o) => !o);
        }}
      >
        <span className="nm-unitbadge" data-status="none">
          <UnitIcon icon={shown} />
        </span>
        <span id={`${labelId}-v`}>
          {label}
          {value ? null : <span className="nm-muted"> {t('· төрлөөс')}</span>}
        </span>
        <svg
          className="nm-chevron"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          aria-hidden="true"
        >
          <path d="m4 6 4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <span className="nm-field__hint">{t('Техник, мотоцикл, онгоц, ажилтан гэх мэт')}</span>
      {open ? (
        <div className="nm-iconpicker unit-form__picker" role="dialog" aria-label={t('Icon сонгох')}>
          <div className="nm-iconpicker__head">
            <div className="nm-search">
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                <circle cx="7" cy="7" r="4.5" />
                <path d="m10.5 10.5 3 3" strokeLinecap="round" />
              </svg>
              <input
                className="nm-input"
                placeholder={t('Хайх: кран, морь, онгоц')}
                aria-label={t('Icon хайх')}
                autoComplete="off"
                autoFocus
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                }}
              />
            </div>
          </div>
          <div className="nm-iconpicker__body">
            {groups.length === 0 ? <p className="nm-muted">{t('Тохирох icon алга')}</p> : null}
            {groups.map((c) => (
              <div key={c.key}>
                <div className="nm-iconpicker__group" id={`${labelId}-${c.key}`}>
                  {c.label}
                </div>
                <div className="nm-iconpicker__grid" role="radiogroup" aria-labelledby={`${labelId}-${c.key}`}>
                  {c.icons.map((k) => (
                    <button
                      key={k}
                      type="button"
                      role="radio"
                      className="nm-iconopt"
                      aria-checked={k === value}
                      aria-label={UNIT_ICONS[k].label}
                      title={UNIT_ICONS[k].label}
                      onClick={() => {
                        onChange(k);
                        setOpen(false);
                      }}
                    >
                      <UnitIcon icon={k} size={22} />
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <div className="nm-iconpicker__foot">
            {value ? (
              <button
                type="button"
                className="nm-btn nm-btn--ghost nm-btn--sm"
                onClick={() => {
                  onChange('');
                  setOpen(false);
                }}
              >
                {t('Төрлийн анхдагч icon')}
              </button>
            ) : (
              <span>{t('Одоо: төрлийн анхдагч')}</span>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ColorField({ value, onChange }: { value: string; onChange: (k: string) => void }) {
  const labelId = useId();
  const current = UNIT_COLORS.find((c) => c.key === value);
  return (
    <div className="nm-field is-wide">
      <span className="nm-field__label" id={labelId}>
        {t('Өнгө')} <span className="nm-opt">· {current ? current.label : t('сонгоогүй')}</span>
      </span>
      <div className="nm-swatches" role="radiogroup" aria-labelledby={labelId}>
        {UNIT_COLORS.map((c) => (
          <button
            key={c.key}
            type="button"
            role="radio"
            className="nm-swatch"
            aria-checked={c.key === value}
            aria-label={c.label}
            title={c.label}
            style={{ '--unit-color': c.hex } as CSSProperties}
            onClick={() => {
              onChange(c.key === value ? '' : c.key);
            }}
          />
        ))}
      </div>
      <span className="nm-field__hint">{t('Машины бодит өнгө — газрын зураг, жагсаалтаас шууд танина')}</span>
    </div>
  );
}

function GroupPicker({
  groups,
  value,
  error,
  onChange,
}: {
  groups: readonly Group[];
  value: readonly string[];
  error: string | undefined;
  onChange: (g: string[]) => void;
}) {
  const tree = useMemo(() => buildTree(groups), [groups]);
  const id = useId();
  if (groups.length === 0) {
    return (
      <p className="nm-muted">
        {t('Бүлэг алга. Эндээс үүсгэнэ:')} <Link href="/settings/groups">{t('Тохиргоо → Машины бүлэг')}</Link>
      </p>
    );
  }
  const picked = new Set(value);
  return (
    <fieldset className="unit-form__groups" aria-describedby={`${id}-h`} aria-invalid={error ? true : undefined}>
      <legend className="nm-sr">{t('Бүлэг')}</legend>
      <ul>
        {tree.map(({ group: g, depth }) => (
          <li key={g.id} style={{ paddingInlineStart: `${String(depth * 20)}px` }}>
            <label>
              <input
                type="checkbox"
                checked={picked.has(g.id)}
                onChange={() => {
                  onChange(picked.has(g.id) ? value.filter((x) => x !== g.id) : [...value, g.id]);
                }}
              />
              <span>{g.name}</span>
            </label>
          </li>
        ))}
      </ul>
      <span className={error ? 'nm-field__error' : 'nm-field__hint'} id={`${id}-h`}>
        {error ??
          (value.length > 0
            ? t('{0} бүлэг сонгосон', String(value.length))
            : t('Хамгийн ихдээ {0}', String(MAX_GROUPS)))}
      </span>
    </fieldset>
  );
}
