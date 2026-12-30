'use client';
// Захиалгын жагсаалт (M07, ADR-0021): төлөвөөр шүүх, хайх; баруун талд дэлгэрэнгүй, маягт, импорт.
import { t as tr } from '@/i18n/t';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LeaveDialog } from '@/geofences/fields';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { listPlaces, type Place } from '@/places/places-api';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import DriverActionsDialog from './DriverActionsDialog';
import ImportOrders from './ImportOrders';
import OrderDetail, { sizeText } from './OrderDetail';
import OrderForm from './OrderForm';
import { windowText } from './order-time';
import {
  type DriverAction,
  listDriverActions,
  listOrders,
  OPEN,
  type Order,
  type OrderStatus,
  ordersSummary,
  type Summary,
} from './orders-api';
import { indexPlaces } from './place-match';
import { isLate, StatusTag } from './StatusTag';

const TABS: { key: string; label: string; status: readonly OrderStatus[] | null }[] = [
  { key: 'open', label: tr('Нээлттэй'), status: OPEN },
  { key: 'new', label: tr('Шинэ#захиалга'), status: ['new'] },
  { key: 'assigned', label: tr('Оноосон'), status: ['assigned', 'accepted'] },
  { key: 'in_progress', label: tr('Замдаа'), status: ['in_progress'] },
  { key: 'delivered', label: tr('Хүргэсэн'), status: ['delivered'] },
  { key: 'failed', label: tr('Амжилтгүй'), status: ['failed'] },
  { key: 'cancelled', label: tr('Цуцалсан'), status: ['cancelled'] },
  { key: 'all', label: tr('Бүгд'), status: null },
];
type Panel = { kind: 'detail'; id: string } | { kind: 'form'; order: Order | null } | { kind: 'import' } | null;

export default function OrdersView({ initialOrder }: { initialOrder: string | null }) {
  const { block, handle } = useSettingsErrors();
  const [tab, setTab] = useState('open');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [missing, setMissing] = useState(false);
  const [list, setList] = useState<{ data: Order[]; next: string | null } | null>(null);
  const [tz, setTz] = useState<string | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [reviews, setReviews] = useState<DriverAction[]>([]);
  const [reviewing, setReviewing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [panel, setPanel] = useState<Panel>(initialOrder ? { kind: 'detail', id: initialOrder } : null);
  // Маягтад хадгалаагүй зүйл байхад өөр самбар нээх гэвэл эхлээд асууна.
  const dirty = useRef(false);
  const [pending, setPending] = useState<Panel>(null);
  const onDirty = useCallback((d: boolean) => {
    dirty.current = d;
  }, []);
  const go = (p: Panel) => {
    if (dirty.current) setPending(p);
    else setPanel(p);
  };
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [placesFailed, setPlacesFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const index = useMemo(() => indexPlaces(places ?? []), [places]);
  const filter = useMemo(
    () => ({ status: TABS.find((t) => t.key === tab)?.status ?? null, q: query, missing }),
    [tab, query, missing],
  );

  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(q);
    }, 300);
    return () => {
      clearTimeout(t);
    };
  }, [q]);
  useEffect(() => {
    const t = setInterval(() => {
      setNow(Date.now());
    }, 60_000);
    return () => {
      clearInterval(t);
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    listOrders(filter, null).then(
      (p) => {
        if (cancelled) return;
        setList({ data: p.data, next: p.next_cursor });
        setTz(p.timezone);
        setError(null);
      },
      (err: unknown) => {
        if (!cancelled) setError(handle(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [filter, version, handle]);
  useEffect(() => {
    let cancelled = false;
    ordersSummary().then(
      (s) => {
        if (!cancelled) setSummary(s);
      },
      // Тоо нь туслах мэдээлэл: жагсаалтын алдаа л харагдана.
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [version]);
  // Жолоочийн апп хэдийд ч илгээж болно: минут тутам шалгана.
  useEffect(() => {
    let cancelled = false;
    listDriverActions().then(
      (r) => {
        if (!cancelled) setReviews(r);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [version, now]);
  useEffect(() => {
    let cancelled = false;
    listPlaces().then(
      (p) => {
        if (!cancelled) setPlaces(p);
      },
      () => {
        if (cancelled) return;
        setPlaces([]);
        setPlacesFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const refresh = useCallback(() => {
    setVersion((v) => v + 1);
  }, []);
  const close = useCallback(() => {
    setPanel(null);
  }, []);
  if (block) return <TenantBlockedNotice block={block} />;

  const count = (key: string): number | null => {
    if (!summary) return null;
    if (key === 'open') return Object.values(summary.counts).reduce((a, b) => a + b, 0);
    if (key === 'assigned') return (summary.counts['assigned'] ?? 0) + (summary.counts['accepted'] ?? 0);
    return summary.counts[key] ?? null;
  };
  const filtered = query.trim() !== '' || missing || tab !== 'open';
  const selected = panel?.kind === 'detail' ? panel.id : null;
  // Маягт, импортод цагийн бүс, цэгүүд хэрэгтэй: ачаалагдтал товч идэвхгүй.
  const near = list?.data.find((o) => o.dropoff.location)?.dropoff.location ?? places?.[0]?.location ?? null;
  const canWrite = tz !== null && places !== null;

  return (
    <div className={panel ? 'ord has-panel' : 'ord'}>
      <div className="units-page">
        <div className="nm-pagehead">
          <h1>{tr('Захиалга')}</h1>
          <div className="units-page__actions">
            <button
              type="button"
              className="nm-btn nm-btn--secondary"
              disabled={!canWrite}
              onClick={() => {
                go({ kind: 'import' });
              }}
            >
              {tr('Excel-ээс оруулах')}
            </button>
            <button
              type="button"
              className="nm-btn nm-btn--primary"
              disabled={!canWrite}
              onClick={() => {
                go({ kind: 'form', order: null });
              }}
            >
              {tr('Шинэ захиалга')}
            </button>
          </div>
        </div>
        <div className="nm-toolbar">
          <div className="nm-search">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" />
              <path d="m10.5 10.5 3 3" strokeLinecap="round" />
            </svg>
            <input
              className="nm-input"
              type="search"
              placeholder={tr('Дугаар, код, нэр, утас, хаяг, ачаа')}
              aria-label={tr('Захиалга хайх')}
              maxLength={200}
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
              }}
            />
          </div>
          <div className="nm-segmented" role="group" aria-label={tr('Төлөвөөр шүүх')}>
            {TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                aria-pressed={tab === t.key}
                onClick={() => {
                  setTab(t.key);
                }}
              >
                {t.label}
                {count(t.key) !== null && <span className="nm-count">{count(t.key)}</span>}
              </button>
            ))}
          </div>
          {(missing || (summary?.missing_location ?? 0) > 0) && (
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm ord-flag"
              aria-pressed={missing}
              onClick={() => {
                setMissing(!missing);
              }}
            >
              {tr('Байршилгүй')} <span className="nm-num">{summary?.missing_location ?? 0}</span>
            </button>
          )}
        </div>
        <div className="units-page__table">
          {reviews.length > 0 && (
            <div className="nm-notice nm-notice--warning ord-review-bar" role="status">
              <div>
                <div className="nm-notice__title">
                  {tr('Жолоочийн {0} тэмдэглэл шийдвэр хүлээж байна', reviews.length)}
                </div>
                {tr('Сүлжээгүй үед хийсэн нь захиалгын одоогийн төлөвтэй зөрсөн.')}
              </div>
              <button
                type="button"
                className="nm-btn nm-btn--secondary"
                onClick={() => {
                  setReviewing(true);
                }}
              >
                {tr('Шалгах')}
              </button>
            </div>
          )}
          {error ? (
            <div className="nm-notice nm-notice--danger units-page__msg" role="alert">
              <div>
                <div className="nm-notice__title">{tr('Захиалгыг ачаалж чадсангүй')}</div>
                {error}
              </div>
            </div>
          ) : !list || !tz ? (
            <p className="nm-muted units-page__msg" role="status">
              {tr('Ачаалж байна…')}
            </p>
          ) : list.data.length === 0 ? (
            filtered ? (
              <p className="nm-muted units-page__msg">{tr('Тохирох захиалга алга.')}</p>
            ) : (
              <div className="units-page__msg">
                <p className="nm-strong">{tr('Нээлттэй захиалга алга')}</p>
                <p className="nm-muted">{tr('«Шинэ захиалга» дарж нэмэх эсвэл Excel-ээс олноор нь оруулна.')}</p>
              </div>
            )
          ) : (
            <table className="nm-table ord-table" aria-label={tr('Захиалга')}>
              <thead>
                <tr>
                  <th scope="col">№</th>
                  <th scope="col">{tr('Төлөв')}</th>
                  <th scope="col">{tr('Хүргэх хаяг')}</th>
                  <th scope="col">{tr('Хугацаа#хүргэх')}</th>
                  <th scope="col">{tr('Хүлээн авагч')}</th>
                  <th scope="col">{tr('Ачаа')}</th>
                  <th scope="col">{tr('Код')}</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((o) => {
                  const late = isLate(o, now);
                  return (
                    <tr
                      key={o.id}
                      aria-selected={selected === o.id}
                      onClick={() => {
                        go({ kind: 'detail', id: o.id });
                      }}
                    >
                      <td>
                        <button
                          type="button"
                          className="ord-link nm-num"
                          aria-label={tr('Захиалга № {0}', String(o.number))}
                        >
                          {o.number}
                        </button>
                      </td>
                      <td>
                        <StatusTag order={o} />
                        {o.route && <small className="nm-muted">{o.route.unit_name}</small>}
                      </td>
                      <td>
                        <div className="ord-clip nm-strong">{o.dropoff.name ?? o.dropoff.address}</div>
                        {o.dropoff.name && o.dropoff.name !== o.dropoff.address && (
                          <small className="ord-clip nm-muted">{o.dropoff.address}</small>
                        )}
                        {!o.dropoff.location && OPEN.includes(o.status) && (
                          <small className="ord-warn">{tr('Байршилгүй')}</small>
                        )}
                      </td>
                      <td className="nm-num">
                        {windowText(o.dropoff, tz) ?? <span className="nm-muted">—</span>}
                        {late && <small className="ord-late">{tr('Хугацаа хэтэрсэн#хүргэх')}</small>}
                      </td>
                      <td>
                        <div className="ord-clip">{o.customer ?? <span className="nm-muted">—</span>}</div>
                        {o.phone && <small className="nm-muted nm-num">{o.phone}</small>}
                      </td>
                      <td>
                        <div className="ord-clip">
                          {o.goods ?? (sizeText(o) ? null : <span className="nm-muted">—</span>)}
                        </div>
                        {sizeText(o) && <small className="nm-muted nm-num">{sizeText(o)}</small>}
                      </td>
                      <td>
                        <div className="ord-clip">{o.external_id ?? <span className="nm-muted">—</span>}</div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {list?.next && !error && (
            <div className="units-page__msg">
              <button
                type="button"
                className="nm-btn nm-btn--secondary"
                disabled={more}
                onClick={() => {
                  setMore(true);
                  setMoreError(null);
                  const from = list;
                  listOrders(filter, list.next)
                    .then(
                      (p) => {
                        // Энэ хооронд шүүлтүүр солигдсон бол хуучин хуудсыг залгахгүй.
                        setList((cur) =>
                          cur === from ? { data: [...cur.data, ...p.data], next: p.next_cursor } : cur,
                        );
                      },
                      (err: unknown) => {
                        setMoreError(handle(err));
                      },
                    )
                    .finally(() => {
                      setMore(false);
                    });
                }}
              >
                {more ? tr('Ачаалж байна…') : tr('Дараагийн 100')}
              </button>
              {moreError && (
                <p className="nm-field__error" role="alert">
                  {moreError}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
      {panel && tz && (
        <aside className="ord__panel" aria-label={tr('Захиалгын самбар')}>
          {panel.kind === 'detail' ? (
            <OrderDetail
              key={panel.id}
              id={panel.id}
              version={version}
              tz={tz}
              onError={handle}
              onClose={close}
              onChanged={refresh}
              onEdit={(order) => {
                setPanel({ kind: 'form', order });
              }}
            />
          ) : panel.kind === 'form' ? (
            <OrderForm
              key={panel.order?.id ?? 'new'}
              order={panel.order}
              places={index}
              near={near}
              tz={tz}
              onError={handle}
              onDirty={onDirty}
              onCancel={() => {
                setPanel(panel.order ? { kind: 'detail', id: panel.order.id } : null);
              }}
              onSaved={(o) => {
                setPanel({ kind: 'detail', id: o.id });
                refresh();
              }}
            />
          ) : (
            <ImportOrders
              places={index}
              placesFailed={placesFailed}
              tz={tz}
              onError={handle}
              onImported={refresh}
              onClose={close}
            />
          )}
        </aside>
      )}
      {reviewing && tz && (
        <DriverActionsDialog
          items={reviews}
          tz={tz}
          onError={handle}
          onChanged={refresh}
          onClose={() => {
            setReviewing(false);
          }}
        />
      )}
      {pending && (
        <LeaveDialog
          onStay={() => {
            setPending(null);
          }}
          onLeave={() => {
            setPending(null);
            setPanel(pending);
          }}
        />
      )}
    </div>
  );
}
