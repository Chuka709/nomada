// Нэг маршрут: дүн, цэгүүд дарааллаар, эхлүүлэх, засах, устгах.
import { t } from '@/i18n/t';
import Link from 'next/link';
import { useId, useState } from 'react';
import { sizeText } from '@/orders/OrderDetail';
import { windowText } from '@/orders/order-time';
import { StatusTag } from '@/orders/StatusTag';
import { useModal } from '@/ui/use-modal';
import { clock, duration, isLocked, km, load } from './route-draft';
import { deleteRoute, PLAN_ERROR, replanRoute, type Route, startRoute } from './routes-api';
import { etaNotice, etaText, isLate, STOP_STATE, stopState, visitText } from './route-progress';
import { RouteStatus } from './RouteStatus';
import VisitDialog from './VisitDialog';
import { mapLink } from '@/units/map-link';

export const PLAN_NOTE = t('Цаг нь ойролцоо: амралт, замын түгжрэл, шороон замын байдал ороогүй.');

export default function RouteDetail({
  route: r,
  tz,
  onBack,
  onEdit,
  onChanged,
  onDeleted,
  onError,
}: {
  route: Route;
  tz: string;
  onBack: () => void;
  onEdit: () => void;
  onChanged: (r: Route) => void;
  onDeleted: () => void;
  onError: (err: unknown) => string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [marking, setMarking] = useState<string | null>(null);
  const run = <T,>(job: Promise<T>, done: (v: T) => void) => {
    setBusy(true);
    setError(null);
    job
      .then(done, (err: unknown) => {
        setError(onError(err));
      })
      .finally(() => {
        setBusy(false);
      });
  };
  const orders = r.stops.flatMap((s) => s.orders);
  const waiting = orders.some((o) => o.status === 'assigned' || o.status === 'accepted');
  const removable = !orders.some(isLocked);
  const total = load(r.stops);
  const size = sizeText(total);
  const ctx = { date: r.date, tz };
  const notice = r.eta && etaNotice(r.eta, ctx);
  const marked = r.stops.find((s) => s.id === marking);
  const ranged = r.eta?.end_range ?? r.stops.some((s) => s.eta?.range);
  return (
    <div className="geo__form">
      <header className="geo__head">
        <h2 className="ord-title">
          {r.unit.name} <RouteStatus status={r.status} />
        </h2>
        <div className="geo__headbtns">
          <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" disabled={busy} onClick={onEdit}>
            {t('Засах')}
          </button>
          <button
            type="button"
            className="nm-btn nm-btn--ghost nm-btn--icon nm-btn--sm"
            aria-label={t('Хаах')}
            onClick={onBack}
          >
            ✕
          </button>
        </div>
      </header>
      <div className="geo__fields">
        {error && (
          <p className="nm-field__error" role="alert">
            {error}
          </p>
        )}
        <dl className="nm-dl">
          <dt>{t('Гарах#маршрут')}</dt>
          <dd className="nm-num">
            {clock(r.start_at, r.date, tz)}
            {r.start && ` · ${r.start.name}`}
          </dd>
          {r.eta?.end_at && (
            <>
              <dt>{t('Одоогийнхоор дуусах')}</dt>
              <dd className={`nm-num ${r.eta.stale ? 'nm-muted' : 'nm-strong'}`}>
                {etaText(r.eta.end_at, r.eta.end_range, ctx)}
              </dd>
            </>
          )}
          {r.plan && (
            <>
              <dt>{r.started_at ? t('Төлөвлөсөн дуусах') : t('Дуусах#маршрут')}</dt>
              <dd className="nm-num">
                {clock(r.plan.end_at, r.date, tz)}
                {r.return_to_start && t(' · эхэлсэн газартаа буцна')}
              </dd>
              <dt>{t('Зам#маршрут')}</dt>
              <dd className="nm-num">{t('{0} · {1} явна', km(r.plan.distance_m), duration(r.plan.drive_s))}</dd>
            </>
          )}
          {r.finished_at && (
            <>
              <dt>{t('Дууссан')}</dt>
              <dd className="nm-num">{clock(r.finished_at, r.date, tz)}</dd>
            </>
          )}
          <dt>{t('Ачаа')}</dt>
          <dd className="nm-num">{t('{0} захиалга{1}', total.count, size && ` · ${size}`)}</dd>
          {r.note && (
            <>
              <dt>{t('Тэмдэглэл')}</dt>
              <dd className="ord-text">{r.note}</dd>
            </>
          )}
        </dl>
        {r.plan_error && (
          <div className="ord-missing" role="status">
            <span>{PLAN_ERROR[r.plan_error]}</span>
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm"
              disabled={busy}
              onClick={() => {
                run(replanRoute(r.id), onChanged);
              }}
            >
              {t('Дахин тооцох')}
            </button>
          </div>
        )}
        {r.eta && (
          <p className="rt-live" role="status">
            {notice && <span className={r.eta.error ? 'ord-warn' : 'nm-muted'}>{notice}</span>}
            <Link href={mapLink(r.unit.id)}>{t('Машиныг газрын зурагт харах')}</Link>
          </p>
        )}
        <ol className="rt-stops">
          {r.stops.map((s, i) => {
            const when = windowText(s.window, tz);
            const state = r.started_at ? stopState(s) : 'waiting';
            const late = isLate(r, s);
            const visited = visitText(s, ctx);
            return (
              <li key={s.id} className="rt-stop">
                <span
                  className="rt-stop__n nm-num"
                  data-late={late || undefined}
                  data-state={r.started_at ? state : undefined}
                  title={r.started_at ? STOP_STATE[state] : undefined}
                >
                  {i + 1}
                </span>
                <div className="rt-stop__body">
                  <div className="rt-stop__head">
                    <span className="nm-strong">{s.name ?? s.address}</span>
                    {s.eta ? (
                      <span className={`rt-stop__at nm-num ${r.eta?.stale ? 'nm-muted' : 'nm-strong'}`}>
                        {etaText(s.eta.arrive_at, s.eta.range, ctx)}
                      </span>
                    ) : (
                      !r.started_at &&
                      s.plan && (
                        <span className="rt-stop__at nm-num nm-strong">{clock(s.plan.arrive_at, r.date, tz)}</span>
                      )
                    )}
                  </div>
                  {visited && <small className="nm-num">{visited}</small>}
                  <small className="nm-muted nm-num">
                    {[
                      r.started_at && !s.arrived && s.plan && t('төлөвлөсөн {0}', clock(s.plan.arrive_at, r.date, tz)),
                      !r.started_at && s.plan && s.plan.leg_m > 0 && `${km(s.plan.leg_m)}, ${duration(s.plan.leg_s)}`,
                      !s.arrived && t('{0} мин зогсоно', String(s.service_min)),
                      when && t('цонх {0}', when),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                  {state === 'here' && <small className="rt-here">{t('Одоо энд байна')}</small>}
                  {late && <small className="ord-late">{t('Цонхноосоо хоцорно')}</small>}
                  {s.out_of_order && <small className="ord-warn">{t('Дараалал зөрсөн')}</small>}
                  {r.started_at && (
                    <button
                      type="button"
                      className="rt-mark"
                      aria-label={t(
                        '{0}-р цэг: {1}',
                        String(i + 1),
                        s.arrived ? t('цагийг засах') : t('ирснийг тэмдэглэх'),
                      )}
                      onClick={() => {
                        setMarking(s.id);
                      }}
                    >
                      {s.arrived ? t('Цагийг засах') : t('Ирснийг тэмдэглэх')}
                    </button>
                  )}
                  <ul className="rt-items">
                    {s.orders.map((o) => (
                      <li key={`${o.order_id}${o.action}`}>
                        <Link href={`/orders?order=${o.order_id}`}>№ {o.number}</Link>
                        <span className="ord-clip">
                          {o.action === 'pickup' ? t('Ачих') : (o.customer ?? o.goods ?? t('Буулгах'))}
                        </span>
                        <StatusTag order={o} />
                      </li>
                    ))}
                  </ul>
                </div>
              </li>
            );
          })}
        </ol>
        {(r.plan ?? r.eta) && (
          <p className="nm-muted rt-note">
            {PLAN_NOTE}
            {ranged && t(' 2 цагаас хол цэгийг нэг цагийн хүрээгээр харуулна.')}
          </p>
        )}
      </div>
      {(waiting || removable) && (
        <footer className="geo__foot ord-actions">
          {removable && (
            <button
              type="button"
              className="nm-btn nm-btn--ghost"
              disabled={busy}
              onClick={() => {
                setRemoving(true);
              }}
            >
              {t('Устгах')}
            </button>
          )}
          {waiting && (
            <button
              type="button"
              className="nm-btn nm-btn--primary"
              disabled={busy}
              onClick={() => {
                run(startRoute(r.id), onChanged);
              }}
            >
              {r.status === 'planned' ? t('Замд гаргах') : t('Үлдсэнийг замд гаргах')}
            </button>
          )}
        </footer>
      )}
      {marked && (
        <VisitDialog
          key={marked.id}
          route={r}
          stop={marked}
          tz={tz}
          onClose={() => {
            setMarking(null);
          }}
          onSaved={(next) => {
            setMarking(null);
            onChanged(next);
          }}
          onError={onError}
        />
      )}
      {removing && (
        <RemoveDialog
          name={r.unit.name}
          onClose={() => {
            setRemoving(false);
          }}
          onRemove={() => {
            setRemoving(false);
            run(deleteRoute(r.id), onDeleted);
          }}
        />
      )}
    </div>
  );
}

function RemoveDialog({ name, onClose, onRemove }: { name: string; onClose: () => void; onRemove: () => void }) {
  const [close] = useState(() => onClose);
  const ref = useModal(close);
  const titleId = useId();
  return (
    <dialog ref={ref} className="nm-dialog uf-dialog" role="alertdialog" aria-labelledby={titleId}>
      <div className="nm-dialog__body">
        <h2 className="nm-dialog__title" id={titleId}>
          {t('«{0}» машины маршрутыг устгах уу?', name)}
        </h2>
        <p className="nm-muted">{t('Захиалгууд нь устахгүй: оноогоогүй захиалга руу буцна.')}</p>
      </div>
      <div className="nm-dialog__footer">
        <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose} autoFocus>
          {t('Болих')}
        </button>
        <button type="button" className="nm-btn nm-btn--danger" onClick={onRemove}>
          {t('Устгах')}
        </button>
      </div>
    </dialog>
  );
}
