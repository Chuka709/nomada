'use client';
// Нэг захиалга: мэдээлэл, байршил, төлөв солих, түүх.
import { t as tr } from '@/i18n/t';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { phoneNumbers } from '@/places/places-api';
import { number } from '@/reports/report-format';
import { ShareButton } from '@/share/ShareButton';
import { stamp, windowText } from './order-time';
import {
  type FailReason,
  getOrder,
  OPEN,
  type Order,
  type OrderDetail as Detail,
  type OrderEvent,
  REASON_LABEL,
  setOrderStatus,
  STATUS_LABEL,
  type Stop,
} from './orders-api';
import DeliverDialog from './DeliverDialog';
import PointMap from './PointMap';
import ProofSection from './ProofSection';
import StatusDialog, { type Target } from './StatusDialog';
import { StatusTag } from './StatusTag';

const FIELD_LABEL: Record<string, string> = {
  external_id: tr('код'),
  customer: tr('хүлээн авагч'),
  phone: tr('утас'),
  goods: tr('ачаа'),
  weight_kg: tr('жин'),
  volume_m3: tr('эзлэхүүн'),
  note: tr('тэмдэглэл'),
  pickup: tr('ачаа авах'),
  dropoff: tr('хүргэх хаяг, цаг'),
};
/** Оноосон, хассан машин, өдөр: `[өмнөх, дараах]`. Харах эрхгүй машины нэр ирэхгүй. */
const routeText = (e: OrderEvent): string | null => {
  const pair = e.changes?.['route'];
  if (!Array.isArray(pair)) return null;
  const [from, to] = pair as ({ unit?: string; date?: string } | null)[];
  const at = to ?? from;
  const text = [at?.unit ?? tr('өөр машин'), at?.date].filter(Boolean).join(', ');
  return to ? tr('Машинд оноосон: {0}', text) : tr('Маршрутаас хассан: {0}', text);
};
const eventText = (e: OrderEvent): string => {
  const route = routeText(e);
  if (route) return route;
  if (e.kind === 'created') return tr('Үүсгэсэн');
  if (e.kind === 'edited') {
    return tr(
      'Зассан: {0}',
      Object.keys(e.changes ?? {})
        .map((k) => FIELD_LABEL[k] ?? k)
        .join(', '),
    );
  }
  if (e.to_status === 'new')
    return e.attempt > 1 ? tr('Дахин нээсэн ({0}-р оролдлого)', String(e.attempt)) : tr('Дахин нээсэн');
  if (e.to_status === 'assigned') return tr('Дахин нээсэн');
  return e.to_status ? STATUS_LABEL[e.to_status] : '';
};

export default function OrderDetail({
  id,
  version,
  tz,
  onChanged,
  onEdit,
  onClose,
  onError,
}: {
  id: string;
  /** Өөрчлөгдвөл дахин ачаална. */
  version: number;
  tz: string;
  onChanged: (o: Order) => void;
  onEdit: (o: Order) => void;
  onClose: () => void;
  onError: (err: unknown) => string;
}) {
  const [order, setOrder] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState<Target | 'delivered' | 'proof' | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let cancelled = false;
    getOrder(id).then(
      (o) => {
        if (cancelled) return;
        setOrder(o);
        setError(null);
      },
      (err: unknown) => {
        if (!cancelled) setError(onError(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [id, version, onError]);

  const open = order ? OPEN.includes(order.status) : false;
  const act = (t: Target | 'delivered', label: string, cls: string) => (
    <button
      type="button"
      className={`nm-btn ${cls}`}
      disabled={busy}
      onClick={() => {
        setTarget(t);
      }}
    >
      {label}
    </button>
  );
  return (
    <div className="geo__form">
      <header className="geo__head">
        <h2 className="ord-title">
          {order ? (
            <>
              <span className="nm-num">№ {order.number}</span> <StatusTag order={order} />
            </>
          ) : (
            tr('Захиалга#нэг')
          )}
        </h2>
        <div className="geo__headbtns">
          {order && open && (
            <ShareButton target={{ order_id: order.id }} title={tr('Захиалга № {0}', String(order.number))} small />
          )}
          {order && open && (
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm"
              onClick={() => {
                onEdit(order);
              }}
            >
              {tr('Засах')}
            </button>
          )}
          <button
            type="button"
            className="nm-btn nm-btn--ghost nm-btn--icon nm-btn--sm"
            aria-label={tr('Хаах')}
            onClick={onClose}
          >
            ✕
          </button>
        </div>
      </header>
      {error && (
        <p className="nm-field__error geo__pad" role="alert">
          {error}
        </p>
      )}
      {!order ? (
        !error && (
          <p className="nm-muted geo__pad" role="status">
            {tr('Ачаалж байна…')}
          </p>
        )
      ) : (
        <div className="geo__fields">
          {(order.status === 'delivered' || order.proofs.length > 0) && (
            <ProofSection
              order={order}
              tz={tz}
              onEdit={() => {
                setTarget('proof');
              }}
            />
          )}
          <StopView title={tr('Хүргэх')} stop={order.dropoff} tz={tz} />
          {order.dropoff.location ? (
            <PointMap label={tr('Хүргэх байршил')} value={order.dropoff.location} />
          ) : (
            open && (
              <div className="ord-missing">
                <span>{tr('Газрын зураг дээр тэмдэглээгүй байна.')}</span>

                <button
                  type="button"
                  className="nm-btn nm-btn--secondary nm-btn--sm"
                  onClick={() => {
                    onEdit(order);
                  }}
                >
                  {tr('Тэмдэглэх')}
                </button>
              </div>
            )
          )}
          <dl className="nm-dl">
            {order.route && (
              <>
                <dt>{tr('Машин')}</dt>
                <dd>
                  <Link href={`/routes?date=${order.route.date}&route=${order.route.id}`}>
                    {order.route.unit_name}, <span className="nm-num">{order.route.date}</span>
                  </Link>
                </dd>
              </>
            )}
            {order.customer && (
              <>
                <dt>{tr('Хүлээн авагч')}</dt>
                <dd>{order.customer}</dd>
              </>
            )}
            {order.phone && (
              <>
                <dt>{tr('Утас')}</dt>
                <dd>
                  {phoneNumbers(order.phone).map((p, i) => (
                    <span key={p.href}>
                      {i > 0 && ', '}
                      <a href={p.href}>{p.label}</a>
                    </span>
                  ))}
                </dd>
              </>
            )}
            {order.goods && (
              <>
                <dt>{tr('Ачаа')}</dt>
                <dd className="ord-text">{order.goods}</dd>
              </>
            )}
            {(order.weight_kg !== null || order.volume_m3 !== null) && (
              <>
                <dt>{tr('Хэмжээ')}</dt>
                <dd>{sizeText(order)}</dd>
              </>
            )}
            {order.attempt > 1 && (
              <>
                <dt>{tr('Оролдлого')}</dt>
                <dd>{order.attempt}</dd>
              </>
            )}
            {order.external_id && (
              <>
                <dt>{tr('Код')}</dt>
                <dd>{order.external_id}</dd>
              </>
            )}
            {order.note && (
              <>
                <dt>{tr('Тэмдэглэл')}</dt>
                <dd className="ord-text">{order.note}</dd>
              </>
            )}
          </dl>
          {order.pickup && <StopView title={tr('Ачаа авах')} stop={order.pickup} tz={tz} />}
          <section className="ord-sec">
            <h3>{tr('Түүх')}</h3>
            <ol className="ord-history">
              {order.events.map((e) => (
                <li key={e.id}>
                  <div>
                    {eventText(e)}
                    {e.reason && `: ${REASON_LABEL[e.reason as FailReason].toLowerCase()}`}
                  </div>
                  {e.note && <div className="ord-text">«{e.note}»</div>}
                  <small className="nm-muted nm-num">
                    {stamp(e.occurred_at, tz)}
                    {e.actor && ` · ${e.source === 'api' ? 'API: ' : ''}${e.actor}`}
                  </small>
                </li>
              ))}
            </ol>
          </section>
        </div>
      )}
      {order && (
        <footer className="geo__foot ord-actions">
          {open ? (
            <>
              {act('cancelled', tr('Цуцлах#захиалга'), 'nm-btn--ghost')}
              {act('failed', tr('Амжилтгүй'), 'nm-btn--secondary')}
              {order.status === 'new' && order.dropoff.location && order.pickup?.location !== null && (
                <Link className="nm-btn nm-btn--secondary" href={`/routes?order=${order.id}`}>
                  {tr('Машинд оноох')}
                </Link>
              )}
              {order.status !== 'in_progress' && (
                <button
                  type="button"
                  className="nm-btn nm-btn--secondary"
                  disabled={busy}
                  onClick={() => {
                    setBusy(true);
                    setOrderStatus(order.id, { status: 'in_progress', action_id: crypto.randomUUID() })
                      .then(onChanged, (err: unknown) => {
                        setError(onError(err));
                      })
                      .finally(() => {
                        setBusy(false);
                      });
                  }}
                >
                  {tr('Замдаа')}
                </button>
              )}
              {act('delivered', tr('Хүргэсэн'), 'nm-btn--primary')}
            </>
          ) : (
            act('new', tr('Дахин нээх'), 'nm-btn--secondary')
          )}
        </footer>
      )}
      {order && (target === 'delivered' || target === 'proof') && (
        <DeliverDialog
          order={order}
          mode={target === 'proof' ? 'proof' : 'deliver'}
          tz={tz}
          onError={onError}
          onClose={() => {
            setTarget(null);
            onChanged(order);
          }}
          onDone={(o) => {
            setTarget(null);
            onChanged(o);
          }}
        />
      )}
      {order && target && target !== 'delivered' && target !== 'proof' && (
        <StatusDialog
          order={order}
          target={target}
          onError={onError}
          onClose={() => {
            setTarget(null);
            // Өөр хүн төлөвийг нь сольсноос болж татгалзсан байж болно: шинэ байдлыг харуулна.
            onChanged(order);
          }}
          onDone={(o) => {
            setTarget(null);
            onChanged(o);
          }}
        />
      )}
    </div>
  );
}

export const sizeText = (o: Pick<Order, 'weight_kg' | 'volume_m3'>): string =>
  [
    o.weight_kg !== null && tr('{0} кг', number(o.weight_kg, Number.isInteger(o.weight_kg) ? 0 : 1)),
    o.volume_m3 !== null && tr('{0} м³', number(o.volume_m3, Number.isInteger(o.volume_m3) ? 0 : 2)),
  ]
    .filter(Boolean)
    .join(' · ');

function StopView({ title, stop, tz }: { title: string; stop: Stop; tz: string }) {
  const when = windowText(stop, tz);
  return (
    <section className="ord-sec">
      <h3>{title}</h3>
      <div className="nm-strong">{stop.name ?? stop.address}</div>
      {stop.name && stop.name !== stop.address && <div>{stop.address}</div>}
      {when && <div className="nm-num">{when}</div>}
    </section>
  );
}
