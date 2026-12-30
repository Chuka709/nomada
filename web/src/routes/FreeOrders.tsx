// Оноогоогүй захиалгууд: жагсаалтад сонгох (тэмдэглэх), эсвэл засаж буй маршрутад шууд нэмэх.
import { t } from '@/i18n/t';
import Link from 'next/link';
import { useState } from 'react';
import { sizeText } from '@/orders/OrderDetail';
import { windowText } from '@/orders/order-time';
import type { Order } from '@/orders/orders-api';
import { canRoute } from './route-draft';

const SHOWN = 100;
const due = (o: Order): string => o.dropoff.to ?? o.dropoff.from ?? '9999';
const text = (o: Order): string =>
  [o.number, o.external_id, o.customer, o.phone, o.goods, o.dropoff.name, o.dropoff.address].join(' ').toLowerCase();

export default function FreeOrders({
  orders,
  more,
  tz,
  picked,
  onToggle,
  adding,
}: {
  orders: readonly Order[];
  /** Ачаалсан хязгаараас олон захиалга байгаа. */
  more: boolean;
  tz: string;
  picked: ReadonlySet<string>;
  onToggle: (o: Order) => void;
  /** Тэмдэглэх биш, шууд нэмэх товч. */
  adding: boolean;
}) {
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase().replace(/^№\s*/, '');
  const found = orders
    .filter((o) => needle === '' || text(o).includes(needle))
    .sort((a, b) => due(a).localeCompare(due(b)));
  if (orders.length === 0) return <p className="nm-muted rt-empty">{t('Оноогоогүй захиалга алга.')}</p>;
  return (
    <>
      <input
        className="nm-input rt-search"
        type="search"
        placeholder={t('Дугаар, нэр, хаягаар хайх')}
        aria-label={t('Оноогоогүй захиалга хайх')}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
        }}
      />
      <ul className="rt-free">
        {found.slice(0, SHOWN).map((o) => {
          const ok = canRoute(o);
          const when = windowText(o.dropoff, tz);
          const info = (
            <span className="rt-free__text">
              <span className="nm-strong">
                <span className="nm-num">№ {o.number}</span> {o.dropoff.name ?? o.dropoff.address}
              </span>
              <small className="nm-muted">
                {[when, o.customer, sizeText(o), o.pickup && t('ачих: {0}', o.pickup.name ?? o.pickup.address)]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            </span>
          );
          return (
            <li key={o.id}>
              {!ok ? (
                <div className="rt-free__row">
                  {info}
                  <Link
                    className="nm-btn nm-btn--secondary nm-btn--sm"
                    href={`/orders?order=${o.id}`}
                    {...(adding ? { target: '_blank' } : {})}
                  >
                    {t('Байршил тэмдэглэх')}
                  </Link>
                </div>
              ) : adding ? (
                <div className="rt-free__row">
                  {info}
                  <button
                    type="button"
                    className="nm-btn nm-btn--secondary nm-btn--sm"
                    aria-label={t('№ {0} захиалгыг нэмэх', String(o.number))}
                    onClick={() => {
                      onToggle(o);
                    }}
                  >
                    {t('Нэмэх')}
                  </button>
                </div>
              ) : (
                <label className="rt-free__row">
                  <input
                    type="checkbox"
                    checked={picked.has(o.id)}
                    onChange={() => {
                      onToggle(o);
                    }}
                  />
                  {info}
                </label>
              )}
            </li>
          );
        })}
      </ul>
      {found.length === 0 && <p className="nm-muted rt-empty">{t('Тохирох захиалга алга.')}</p>}
      {(found.length > SHOWN || more) && (
        <p className="nm-muted rt-empty">
          {t(
            '{0} Бусдыг нь хайж олно уу.',
            found.length > SHOWN ? t('Эхний {0}-г харуулав.', String(SHOWN)) : t('Сүүлд бүртгэсэн 1000-г харуулав.'),
          )}
        </p>
      )}
    </>
  );
}
