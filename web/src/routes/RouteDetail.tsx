// Нэг маршрут: дүн, цэгүүд дарааллаар, эхлүүлэх, засах, устгах.
import Link from 'next/link';
import { useId, useState } from 'react';
import { sizeText } from '@/orders/OrderDetail';
import { windowText } from '@/orders/order-time';
import { StatusTag } from '@/orders/StatusTag';
import { useModal } from '@/ui/use-modal';
import { clock, duration, isLocked, km, load } from './route-draft';
import { deleteRoute, PLAN_ERROR, replanRoute, type Route, startRoute } from './routes-api';
import { RouteStatus } from './RouteStatus';

export const PLAN_NOTE = 'Цаг нь ойролцоо: амралт, замын түгжрэл ороогүй.';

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
  return (
    <div className="geo__form">
      <header className="geo__head">
        <h2 className="ord-title">
          {r.unit.name} <RouteStatus status={r.status} />
        </h2>
        <div className="geo__headbtns">
          <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" disabled={busy} onClick={onEdit}>
            Засах
          </button>
          <button
            type="button"
            className="nm-btn nm-btn--ghost nm-btn--icon nm-btn--sm"
            aria-label="Хаах"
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
          <dt>Гарах</dt>
          <dd className="nm-num">
            {clock(r.start_at, r.date, tz)}
            {r.start && ` · ${r.start.name}`}
          </dd>
          {r.plan && (
            <>
              <dt>Дуусах</dt>
              <dd className="nm-num">
                {clock(r.plan.end_at, r.date, tz)}
                {r.return_to_start && ' · эхэлсэн газартаа буцна'}
              </dd>
              <dt>Зам</dt>
              <dd className="nm-num">
                {km(r.plan.distance_m)} · {duration(r.plan.drive_s)} явна
              </dd>
            </>
          )}
          <dt>Ачаа</dt>
          <dd className="nm-num">
            {total.count} захиалга{size && ` · ${size}`}
          </dd>
          {r.note && (
            <>
              <dt>Тэмдэглэл</dt>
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
              Дахин тооцох
            </button>
          </div>
        )}
        <ol className="rt-stops">
          {r.stops.map((s, i) => {
            const when = windowText(s.window, tz);
            return (
              <li key={s.id} className="rt-stop">
                <span className="rt-stop__n nm-num" data-late={s.plan?.late || undefined}>
                  {i + 1}
                </span>
                <div className="rt-stop__body">
                  <div className="rt-stop__head">
                    <span className="nm-strong">{s.name ?? s.address}</span>
                    {s.plan && <span className="nm-num nm-strong">{clock(s.plan.arrive_at, r.date, tz)}</span>}
                  </div>
                  <small className="nm-muted nm-num">
                    {[
                      s.plan && s.plan.leg_m > 0 && `${km(s.plan.leg_m)}, ${duration(s.plan.leg_s)}`,
                      `${String(s.service_min)} мин зогсоно`,
                      when && `цонх ${when}`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                  {s.plan?.late && <small className="ord-late">Цонхноосоо хоцорно</small>}
                  <ul className="rt-items">
                    {s.orders.map((o) => (
                      <li key={`${o.order_id}${o.action}`}>
                        <Link href={`/orders?order=${o.order_id}`}>№ {o.number}</Link>
                        <span className="ord-clip">
                          {o.action === 'pickup' ? 'Ачих' : (o.customer ?? o.goods ?? 'Буулгах')}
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
        {r.plan && <p className="nm-muted rt-note">{PLAN_NOTE}</p>}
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
              Устгах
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
              {r.status === 'planned' ? 'Замд гаргах' : 'Үлдсэнийг замд гаргах'}
            </button>
          )}
        </footer>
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
          «{name}» машины маршрутыг устгах уу?
        </h2>
        <p className="nm-muted">Захиалгууд нь устахгүй: оноогоогүй захиалга руу буцна.</p>
      </div>
      <div className="nm-dialog__footer">
        <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose} autoFocus>
          Болих
        </button>
        <button type="button" className="nm-btn nm-btn--danger" onClick={onRemove}>
          Устгах
        </button>
      </div>
    </dialog>
  );
}
