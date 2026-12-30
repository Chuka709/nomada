// Маршрут төлөвлөх: машин, гарах цаг, цэгүүдийн дараалал (чирэх эсвэл сумаар), захиалга нэмэх. Цагийг явцад нь тооцно.
import { t } from '@/i18n/t';
import { useId, useMemo, useRef, useState } from 'react';
import { sizeText } from '@/orders/OrderDetail';
import { windowText } from '@/orders/order-time';
import type { Order } from '@/orders/orders-api';
import type { PlaceIndex } from '@/orders/place-match';
import type { BriefUnit } from '@/units/groups-api';
import FreeOrders from './FreeOrders';
import { PLAN_NOTE } from './RouteDetail';
import { clock, type Draft, duration, isLocked, km, load, moveStop } from './route-draft';
import { PLAN_ERROR } from './routes-api';
import type { PreviewState } from './use-preview';

const PICKUP_FIRST = t('Ачих цэг нь буулгахаас өмнө байх ёстой.');

export default function RouteEditor({
  draft: d,
  preview,
  units,
  places,
  free,
  more,
  tz,
  saving,
  error,
  onChange,
  onAdd,
  onRemove,
  onSave,
  onCancel,
}: {
  draft: Draft;
  preview: PreviewState;
  units: readonly BriefUnit[];
  places: PlaceIndex;
  free: readonly Order[];
  more: boolean;
  tz: string;
  saving: boolean;
  error: string | null;
  onChange: (d: Draft) => void;
  onAdd: (o: Order) => void;
  onRemove: (orderId: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [start, setStart] = useState(d.start?.name ?? '');
  const [tried, setTried] = useState(false);
  /** Зөөж болоогүй цэг: тайлбар нь доор нь гарна. */
  const [refused, setRefused] = useState<string | null>(null);
  const drag = useRef<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const options = useMemo(() => places.options.map((o) => <option key={o.place.id} value={o.label} />), [places]);
  const set = (p: Partial<Draft>) => {
    onChange({ ...d, ...p });
  };
  const move = (from: number, to: number) => {
    const next = moveStop(d.stops, from, to);
    if (next) set({ stops: next });
    setRefused(next || from === to ? null : (d.stops[from]?.key ?? null));
  };
  const started = d.stops.some((s) => s.orders.some(isLocked));
  const startBad = start.trim() !== '' && d.start === null;
  const missing = d.unit_id === '' || d.date === '' || d.time === '' || startBad || d.stops.length === 0;
  const total = load(d.stops);
  const plan = preview.preview?.plan;
  const planError = preview.error ?? (preview.preview?.plan_error ? PLAN_ERROR[preview.preview.plan_error] : null);
  return (
    <form
      className="geo__form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (!missing) onSave();
      }}
    >
      <header className="geo__head">
        <h2>{d.id ? t('Маршрут засах') : t('Шинэ маршрут')}</h2>
      </header>
      <div className="geo__fields">
        <div className="nm-field">
          <label className="nm-field__label" htmlFor={`${id}-unit`}>
            {t('Машин')}
          </label>
          <select
            id={`${id}-unit`}
            className="nm-select"
            value={d.unit_id}
            disabled={started}
            aria-invalid={(tried && d.unit_id === '') || undefined}
            onChange={(e) => {
              set({ unit_id: e.target.value });
            }}
          >
            <option value="">{t('Сонгоно уу')}</option>
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
                {u.plate_number && u.plate_number !== u.name ? ` · ${u.plate_number}` : ''}
              </option>
            ))}
          </select>
          {tried && d.unit_id === '' && <span className="nm-field__error">{t('Машин сонгоно уу')}</span>}
          {started && <span className="nm-muted">{t('Замд гарсан тул машиныг солихгүй.')}</span>}
        </div>
        <div className="rt-when">
          <div className="nm-field">
            <label className="nm-field__label" htmlFor={`${id}-date`}>
              {t('Гарах өдөр')}
            </label>
            <input
              id={`${id}-date`}
              className="nm-input nm-num"
              type="date"
              value={d.date}
              aria-invalid={(tried && d.date === '') || undefined}
              onChange={(e) => {
                set({ date: e.target.value });
              }}
            />
          </div>
          <div className="nm-field">
            <label className="nm-field__label" htmlFor={`${id}-time`}>
              {t('Гарах цаг')}
            </label>
            <input
              id={`${id}-time`}
              className="nm-input nm-num"
              type="time"
              value={d.time}
              aria-invalid={(tried && d.time === '') || undefined}
              onChange={(e) => {
                set({ time: e.target.value });
              }}
            />
          </div>
        </div>
        <div className="nm-field">
          <label className="nm-field__label" htmlFor={`${id}-start`}>
            {t('Хаанаас гарах')} <span className="nm-opt">{t('· заавал биш')}</span>
          </label>
          <input
            id={`${id}-start`}
            className="nm-input"
            list={`${id}-places`}
            autoComplete="off"
            placeholder={t('Бүртгэлтэй цэг, жишээ нь агуулах')}
            value={start}
            aria-invalid={(tried && startBad) || undefined}
            onChange={(e) => {
              const text = e.target.value;
              setStart(text);
              const p = places.find(text);
              set({ start: p ? { name: p.name, location: p.location } : null });
            }}
          />
          <datalist id={`${id}-places`}>{options}</datalist>
          {startBad ? (
            <span className={tried ? 'nm-field__error' : 'nm-muted'}>{t('Жагсаалтаас бүртгэлтэй цэг сонгоно уу')}</span>
          ) : (
            !d.start && <span className="nm-muted">{t('Хоосон бол эхний цэгээс эхэлнэ.')}</span>
          )}
          {d.start && (
            <label className="rt-check">
              <input
                type="checkbox"
                checked={d.return_to_start}
                onChange={(e) => {
                  set({ return_to_start: e.target.checked });
                }}
              />
              {t('Эцэст нь эндээ буцаж ирнэ')}
            </label>
          )}
        </div>
        <section className="ord-sec">
          <h3>{t('Цэгүүд')}</h3>
          {d.stops.length === 0 ? (
            <p className={tried ? 'nm-field__error' : 'nm-muted'}>
              {t('Доорх жагсаалтаас эсвэл газрын зураг дээрх цагираг дээр дарж захиалга нэмнэ.')}
            </p>
          ) : (
            <ol className="rt-stops">
              {d.stops.map((s, i) => {
                const p = preview.stops.get(s.key);
                const when = p && windowText(p.window, tz);
                return (
                  <li
                    key={s.key}
                    className={over === i ? 'rt-stop is-over' : 'rt-stop'}
                    draggable
                    onDragStart={(e) => {
                      drag.current = i;
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragOver={(e) => {
                      if (drag.current === null) return;
                      e.preventDefault();
                      if (over !== i) setOver(i);
                    }}
                    onDragEnd={() => {
                      drag.current = null;
                      setOver(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (drag.current !== null) move(drag.current, i);
                    }}
                  >
                    <span className="rt-stop__n nm-num" data-late={p?.plan?.late || undefined}>
                      {i + 1}
                    </span>
                    <div className="rt-stop__body">
                      <div className="rt-stop__head">
                        <span className="nm-strong">{s.name ?? s.address}</span>
                        {p?.plan && (
                          <span className={preview.busy ? 'nm-num nm-strong is-stale' : 'nm-num nm-strong'}>
                            {clock(p.plan.arrive_at, d.date, tz)}
                          </span>
                        )}
                      </div>
                      {when && <small className="nm-muted nm-num">{t('цонх {0}', when)}</small>}
                      {p?.plan?.late && <small className="ord-late">{t('Цонхноосоо хоцорно')}</small>}
                      {refused === s.key && (
                        <small className="nm-field__error" role="alert">
                          {PICKUP_FIRST}
                        </small>
                      )}
                      <ul className="rt-items">
                        {s.orders.map((o) => (
                          <li key={`${o.order_id}${o.action}`}>
                            <span className="nm-num">№ {o.number}</span>
                            <span className="ord-clip">
                              {o.action === 'pickup' ? t('Ачих') : (o.customer ?? t('Буулгах'))}
                            </span>
                            {!isLocked(o) && (
                              <button
                                type="button"
                                className="nm-btn nm-btn--ghost nm-btn--icon nm-btn--sm"
                                aria-label={t('№ {0} захиалгыг маршрутаас хасах', String(o.number))}
                                title={t('Хасах')}
                                onClick={() => {
                                  onRemove(o.order_id);
                                  setRefused(null);
                                }}
                              >
                                ✕
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                      <label className="rt-service">
                        {t('Зогсох')}
                        <input
                          className="nm-input nm-num"
                          type="number"
                          min={0}
                          max={1440}
                          value={s.service_min}
                          onChange={(e) => {
                            const v = Math.min(1440, Math.max(0, Math.round(Number(e.target.value))));
                            set({ stops: d.stops.map((x) => (x.key === s.key ? { ...x, service_min: v } : x)) });
                          }}
                        />
                        {t('мин')}
                      </label>
                    </div>
                    <div className="rt-move">
                      {([-1, 1] as const).map((step) => (
                        <button
                          key={step}
                          type="button"
                          className="nm-btn nm-btn--ghost nm-btn--icon nm-btn--sm"
                          aria-label={
                            step < 0 ? t('{0}-р цэгийг дээш', String(i + 1)) : t('{0}-р цэгийг доош', String(i + 1))
                          }
                          disabled={i + step < 0 || i + step >= d.stops.length}
                          onClick={() => {
                            move(i, i + step);
                          }}
                        >
                          {step < 0 ? '↑' : '↓'}
                        </button>
                      ))}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
          {planError && (
            <p className="ord-warn" role="status">
              {planError}
            </p>
          )}
        </section>
        <section className="ord-sec">
          <h3>{t('Захиалга нэмэх')}</h3>
          <FreeOrders orders={free} more={more} tz={tz} picked={new Set()} adding onToggle={onAdd} />
        </section>
        <div className="nm-field">
          <label className="nm-field__label" htmlFor={`${id}-note`}>
            {t('Тэмдэглэл')} <span className="nm-opt">{t('· заавал биш')}</span>
          </label>
          <textarea
            id={`${id}-note`}
            className="nm-input"
            rows={2}
            maxLength={2000}
            value={d.note}
            onChange={(e) => {
              set({ note: e.target.value });
            }}
          />
        </div>
      </div>
      <footer className="geo__foot rt-foot">
        {error && (
          <p className="nm-field__error" role="alert">
            {error}
          </p>
        )}
        {d.stops.length > 0 && (
          <div className="rt-total nm-num" title={PLAN_NOTE} aria-live="polite">
            <span className="nm-strong">
              {[t('{0} захиалга', String(total.count)), sizeText(total)].filter(Boolean).join(' · ')}
            </span>
            <span className={preview.busy ? 'is-stale' : undefined}>
              {plan
                ? t(
                    '{0} · {1} явна · дуусах {2}',
                    km(plan.distance_m),
                    duration(plan.drive_s),
                    clock(plan.end_at, d.date, tz),
                  )
                : preview.busy && t('Тооцож байна…')}
            </span>
          </div>
        )}
        <button type="button" className="nm-btn nm-btn--secondary" disabled={saving} onClick={onCancel}>
          {t('Болих')}
        </button>
        <button type="submit" className="nm-btn nm-btn--primary" disabled={saving}>
          {saving ? t('Хадгалж байна…') : t('Хадгалах')}
        </button>
      </footer>
    </form>
  );
}
