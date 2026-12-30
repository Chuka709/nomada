'use client';
// Захиалга үүсгэх, засах самбар. Хаягийн талбарт бүртгэлтэй цэгийг сонговол байршил нь цэгээс ирнэ.
import { t } from '@/i18n/t';
import { type SyntheticEvent, useEffect, useId, useMemo, useState } from 'react';
import { LeaveDialog } from '@/geofences/fields';
import { formatCoordinates } from '@/places/places-api';
import { Field } from '@/ui/fields';
import {
  changed,
  type FormErrors,
  locationOf,
  type OrderForm as Form,
  placeOf,
  type StopForm,
  toBody,
  toForm,
} from './order-form';
import { createOrder, type Location, type Order, type Stop, updateOrder } from './orders-api';
import type { PlaceIndex } from './place-match';
import PointMap from './PointMap';

export default function OrderForm({
  order,
  places,
  near,
  tz,
  onSaved,
  onCancel,
  onDirty,
  onError,
}: {
  order: Order | null;
  places: PlaceIndex;
  /** Газрын зургийг хаана нээх: бусад захиалга, цэгийн ойролцоо. */
  near: Location | null;
  tz: string;
  onSaved: (o: Order) => void;
  onCancel: () => void;
  /** Хадгалаагүй өөрчлөлт байгаа эсэх: өөр самбар нээхээс өмнө асууна. */
  onDirty: (dirty: boolean) => void;
  onError: (err: unknown) => string;
}) {
  // Нээх үеийн утга: цэгүүд хожуу ачаалагдвал бичиж байгааг дарахгүй.
  const [start] = useState(() => toForm(order, places, tz));
  const [f, setF] = useState<Form>(start);
  const [errors, setErrors] = useState<FormErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [withPickup, setWithPickup] = useState(order?.pickup != null);
  // Замд гарсны дараа хаяг, ачаа өөрчлөгдөхгүй (API ч мөн татгалзана).
  const locked = order?.status === 'in_progress';
  const set = (patch: Partial<Form>) => {
    setF((x) => ({ ...x, ...patch }));
    setErrors((e) => (Object.keys(e).length > 0 ? {} : e));
  };
  const dirty = JSON.stringify(f) !== JSON.stringify(start);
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

  const submit = (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    const { body, errors: errs } = toBody(f, places, tz);
    setErrors(errs);
    if (Object.keys(errs).length > 0) {
      const form = e.currentTarget;
      requestAnimationFrame(() => {
        form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      });
      return;
    }
    const patch = order ? changed(toBody(start, places, tz).body, body) : body;
    if (order && Object.keys(patch).length === 0) {
      onCancel();
      return;
    }
    setBusy(true);
    setError(null);
    (order ? updateOrder(order.id, patch) : createOrder(body)).then(onSaved, (err: unknown) => {
      setError(onError(err));
      setBusy(false);
    });
  };
  const input = (
    k: 'external_id' | 'customer' | 'phone' | 'goods' | 'weight_kg' | 'volume_m3',
    label: string,
    max: number,
    opts: { wide?: boolean; numeric?: boolean; locked?: boolean } = {},
  ) => (
    <Field label={label} error={errors[k]} wide={opts.wide ?? false}>
      {(id, invalid) => (
        <input
          id={id}
          className={opts.numeric ? 'nm-input nm-num' : 'nm-input'}
          type={k === 'phone' ? 'tel' : 'text'}
          inputMode={opts.numeric ? 'decimal' : undefined}
          maxLength={max}
          disabled={opts.locked}
          value={f[k]}
          aria-invalid={invalid || undefined}
          onChange={(e) => {
            set({ [k]: e.target.value });
          }}
        />
      )}
    </Field>
  );

  return (
    <form className="geo__form" onSubmit={submit} noValidate>
      <header className="geo__head">
        <h2>{order ? t('№ {0} засах', String(order.number)) : t('Шинэ захиалга')}</h2>
      </header>
      <div className="geo__fields">
        {locked && (
          <p className="nm-field__hint">
            {t('Замд гарсан тул хаяг, ачааг өөрчлөхгүй. Утас, цаг, тэмдэглэлийг засаж болно.')}
          </p>
        )}
        <StopFields
          title={t('Хүргэх')}
          prefix="dropoff"
          value={f.dropoff}
          stored={order?.dropoff ?? null}
          places={places}
          near={near}
          errors={errors}
          locked={locked}
          autoFocus={!order}
          onChange={(p) => {
            setF((x) => ({ ...x, dropoff: { ...x.dropoff, ...p } }));
            setErrors({});
          }}
        />
        <section className="ord-sec">
          <h3>{t('Хүлээн авагч')}</h3>
          <div className="nm-formgrid">
            {input('customer', t('Нэр'), 200)}
            {input('phone', t('Утас'), 64)}
          </div>
        </section>
        <section className="ord-sec">
          <h3>{t('Ачаа')}</h3>
          <div className="nm-formgrid">
            {input('goods', t('Юу'), 1000, { wide: true, locked })}
            {input('weight_kg', t('Жин (кг)'), 16, { numeric: true, locked })}
            {input('volume_m3', t('Эзлэхүүн (м³)'), 16, { numeric: true, locked })}
          </div>
        </section>
        {withPickup ? (
          <StopFields
            title={t('Ачаа авах')}
            prefix="pickup"
            value={f.pickup}
            stored={order?.pickup ?? null}
            places={places}
            near={near}
            errors={errors}
            locked={locked}
            onChange={(p) => {
              setF((x) => ({ ...x, pickup: { ...x.pickup, ...p } }));
              setErrors({});
            }}
          />
        ) : (
          !locked && (
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm ord-add"
              onClick={() => {
                setWithPickup(true);
              }}
            >
              {t('Ачаа авах хаяг нэмэх')}
            </button>
          )
        )}
        <section className="ord-sec">
          <h3>{t('Бусад')}</h3>
          <div className="nm-formgrid">
            {input('external_id', t('Танай системийн код'), 128, { wide: true })}
            <Field label={t('Тэмдэглэл')} wide>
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
          {t('Болих')}
        </button>
        <button type="submit" className="nm-btn nm-btn--primary" disabled={busy}>
          {busy ? t('Хадгалж байна…') : t('Хадгалах')}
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

function StopFields({
  title,
  prefix,
  value: s,
  stored,
  places,
  near,
  errors,
  locked,
  autoFocus,
  onChange,
}: {
  title: string;
  prefix: 'dropoff' | 'pickup';
  value: StopForm;
  stored: Stop | null;
  places: PlaceIndex;
  near: Location | null;
  errors: FormErrors;
  locked: boolean;
  autoFocus?: boolean;
  onChange: (p: Partial<StopForm>) => void;
}) {
  const id = useId();
  const [mapOpen, setMapOpen] = useState(prefix === 'dropoff');
  const place = placeOf(s, places);
  const at = locationOf(s, places, stored);
  // Замд гарсан ч тэмдэглээгүй байсан байршлыг нөхөж тавьж болно.
  const fixed = locked && stored?.location != null;
  const options = useMemo(() => places.options.map((o) => <option key={o.place.id} value={o.label} />), [places]);
  return (
    <section className="ord-sec">
      <h3>{title}</h3>
      <Field
        label={t('Хаяг эсвэл бүртгэлтэй цэг')}
        error={errors[`${prefix}.text`]}
        hint={place ? t('Бүртгэлтэй цэг: байршил нь цэгээс ирнэ.') : undefined}
      >
        {(fid, invalid) => (
          <>
            <input
              id={fid}
              className="nm-input"
              list={`${id}-places`}
              maxLength={500}
              autoComplete="off"
              autoFocus={autoFocus}
              disabled={locked}
              value={s.text}
              aria-invalid={invalid || undefined}
              onChange={(e) => {
                const text = e.target.value;
                // Цэг сонговол өмнө тавьсан тэмдэг хүчингүй: эс бөгөөс ачаа хуучин тэмдэг рүү явна.
                onChange(places.find(text) ? { text, coords: '' } : { text });
              }}
            />
            <datalist id={`${id}-places`}>{options}</datalist>
          </>
        )}
      </Field>
      {!place && (
        <Field
          label={t('Байршил (өргөрөг, уртраг)')}
          error={errors[`${prefix}.coords`]}
          hint={
            at || fixed ? undefined : t('Зураг дээр дарж тэмдэглэнэ эсвэл координат бичнэ. Дараа тэмдэглэж ч болно.')
          }
        >
          {(fid, invalid) => (
            <input
              id={fid}
              className="nm-input nm-num"
              placeholder="47.918400, 106.917700"
              disabled={fixed}
              value={s.coords}
              aria-invalid={invalid || undefined}
              onChange={(e) => {
                onChange({ coords: e.target.value });
              }}
            />
          )}
        </Field>
      )}
      {mapOpen ? (
        <PointMap
          label={t('{0} байршил', title)}
          value={at}
          near={near}
          onChange={
            place || fixed
              ? undefined
              : (p) => {
                  onChange({ coords: formatCoordinates(p) });
                }
          }
        />
      ) : (
        <button
          type="button"
          className="nm-btn nm-btn--secondary nm-btn--sm ord-add"
          onClick={() => {
            setMapOpen(true);
          }}
        >
          {t('Газрын зураг дээр харах')}
        </button>
      )}
      <div className="ord-when">
        <Field label={t('Огноо')} error={errors[`${prefix}.date`]}>
          {(fid, invalid) => (
            <input
              id={fid}
              className="nm-input nm-num"
              type="date"
              value={s.date}
              aria-invalid={invalid || undefined}
              onChange={(e) => {
                onChange({ date: e.target.value });
              }}
            />
          )}
        </Field>
        {(['from', 'to'] as const).map((k) => (
          <Field key={k} label={k === 'from' ? t('Эхлэх цаг') : t('Дуусах цаг')} error={errors[`${prefix}.${k}`]}>
            {(fid, invalid) => (
              <input
                id={fid}
                className="nm-input nm-num"
                type="time"
                value={s[k]}
                aria-invalid={invalid || undefined}
                onChange={(e) => {
                  onChange({ [k]: e.target.value });
                }}
              />
            )}
          </Field>
        ))}
      </div>
    </section>
  );
}
