'use client';
// Маршрут (M07, ADR-0021): өдрийн маршрутууд, оноогоогүй захиалга, газрын зураг дээр төлөвлөх.
import { t as tr } from '@/i18n/t';
import type { Map as MlMap } from 'maplibre-gl';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LeaveDialog } from '@/geofences/fields';
import MongoliaMap from '@/map/MongoliaMap';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { localParts } from '@/orders/order-time';
import { getOrder, listOrders, type Order } from '@/orders/orders-api';
import { indexPlaces } from '@/orders/place-match';
import { listPlaces, type Place } from '@/places/places-api';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { type BriefUnit, listBriefUnits } from '@/units/groups-api';
import FreeOrders from './FreeOrders';
import RouteDetail from './RouteDetail';
import RouteEditor from './RouteEditor';
import { addOrder, canRoute, clock, type Draft, fromRoute, km, removeOrder, shiftDate, toInput } from './route-draft';
import { getRoute, listRoutes, type Point, type Route, saveRoute } from './routes-api';
import { attachRoutesLayer, type RoutesLayer } from './routes-layer';
import { etaText, isLate, nextStop, stopState } from './route-progress';
import { RouteStatus } from './RouteStatus';
import { usePreview } from './use-preview';

const REFRESH_MS = 60_000;
const FREE_PAGES = 10;

async function loadFree(): Promise<{ orders: Order[]; more: boolean; tz: string }> {
  const filter = { status: ['new' as const], q: '', missing: false };
  let page = await listOrders(filter, null);
  const orders = [...page.data];
  for (let i = 1; page.next_cursor && i < FREE_PAGES; i += 1) {
    page = await listOrders(filter, page.next_cursor);
    orders.push(...page.data);
  }
  return { orders, more: page.next_cursor !== null, tz: page.timezone };
}
const pointsOf = (r: Pick<Draft | Route, 'start' | 'stops'>): Point[] => [
  ...(r.start ? [r.start.location] : []),
  ...r.stops.map((s) => s.location),
];

export default function RoutesView({
  initialDate,
  initialRoute,
  initialOrder,
}: {
  initialDate: string | null;
  initialRoute: string | null;
  initialOrder: string | null;
}) {
  const { block, handle } = useSettingsErrors();
  const [picker, setPicker] = useState(initialDate);
  const [free, setFree] = useState<Awaited<ReturnType<typeof loadFree>> | null>(null);
  const [list, setList] = useState<{ date: string; data: Route[] } | null>(null);
  const [units, setUnits] = useState<BriefUnit[] | null>(null);
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [selected, setSelected] = useState(initialRoute);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(initialOrder ? [initialOrder] : []));
  const [edit, setEdit] = useState<{ draft: Draft; base: string } | null>(null);
  /** Засварт хассан ч санд оноосон хэвээр захиалга: дахин нэмэх боломжтой байлгана. */
  const [released, setReleased] = useState<Order[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const [map, setMap] = useState<MlMap | null>(null);
  const layer = useRef<RoutesLayer | null>(null);

  const tz = free?.tz ?? null;
  const [today, setToday] = useState<string | null>(null);
  const date = picker ?? today;
  const index = useMemo(() => indexPlaces(places ?? []), [places]);
  const preview = usePreview(edit?.draft ?? null, tz, handle);
  const routes = useMemo(() => (list && list.date === date ? list.data : null), [list, date]);
  const route = routes?.find((r) => r.id === selected) ?? null;
  const inDraft = useMemo(() => new Set(edit?.draft.stops.flatMap((s) => s.orders.map((o) => o.order_id))), [edit]);
  const open = useMemo(
    () => [...released, ...(free?.orders ?? [])].filter((o) => !inDraft.has(o.id)),
    [released, free, inDraft],
  );

  useEffect(() => {
    let cancelled = false;
    loadFree().then(
      (f) => {
        if (cancelled) return;
        setFree(f);
        setToday(localParts(new Date().toISOString(), f.tz).date);
        // Энэ хооронд өөр хүн оноосон захиалга сонголтод үлдэхгүй.
        setPicked((old) => new Set(f.orders.filter((o) => old.has(o.id) && canRoute(o)).map((o) => o.id)));
      },
      (err: unknown) => {
        if (!cancelled) setError(handle(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [version, handle]);
  // Анхааруулгаас ирэхэд өдөр нь мэдэгдэхгүй: маршрутаас нь авна.
  useEffect(() => {
    if (initialDate !== null || initialRoute === null) return;
    let cancelled = false;
    getRoute(initialRoute).then(
      (r) => {
        if (!cancelled) setPicker((cur) => cur ?? r.date);
      },
      (err: unknown) => {
        if (!cancelled) setError(handle(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [initialDate, initialRoute, handle]);
  useEffect(() => {
    if (!date) return;
    let cancelled = false;
    listRoutes(date).then(
      (data) => {
        if (cancelled) return;
        setList({ date, data });
        setError(null);
      },
      (err: unknown) => {
        if (!cancelled) setError(handle(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [date, version, handle]);
  useEffect(() => {
    let cancelled = false;
    Promise.all([listBriefUnits(), listPlaces().catch((): Place[] => [])]).then(
      ([u, p]) => {
        if (cancelled) return;
        setUnits(u.filter((x) => x.active !== false));
        setPlaces(p);
      },
      (err: unknown) => {
        if (!cancelled) setError(handle(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [handle]);
  const editing = edit !== null;
  useEffect(() => {
    if (editing) return;
    const t = setInterval(() => {
      if (!document.hidden) setVersion((v) => v + 1);
    }, REFRESH_MS);
    return () => {
      clearInterval(t);
    };
  }, [editing]);

  const toggle = (o: Order) => {
    if (!canRoute(o)) return;
    if (edit) {
      setEdit({ ...edit, draft: { ...edit.draft, stops: addOrder(edit.draft.stops, o) } });
      return;
    }
    const next = new Set(picked);
    if (!next.delete(o.id)) next.add(o.id);
    setPicked(next);
  };
  const drop = (orderId: string) => {
    if (!edit) return;
    setEdit({ ...edit, draft: { ...edit.draft, stops: removeOrder(edit.draft.stops, orderId) } });
    if ([...released, ...(free?.orders ?? [])].some((o) => o.id === orderId)) return;
    getOrder(orderId).then(
      (o) => {
        setReleased((old) => [o, ...old.filter((x) => x.id !== o.id)]);
      },
      (err: unknown) => {
        setSaveError(handle(err));
      },
    );
  };
  const guard = (go: () => void) => {
    if (edit && JSON.stringify(edit.draft) !== edit.base) setLeaving(() => go);
    else go();
  };
  const refresh = () => {
    setVersion((v) => v + 1);
  };
  const put = (r: Route) => {
    setList((cur) =>
      cur?.date === r.date
        ? {
            ...cur,
            data: cur.data.some((x) => x.id === r.id) ? cur.data.map((x) => (x.id === r.id ? r : x)) : [...cur.data, r],
          }
        : cur,
    );
    setSelected(r.id);
    refresh();
  };

  // Газрын зургийн дарах үйлдэл үргэлж сүүлийн төлөвтэй ажиллана.
  const actions = useRef<{ route: (id: string) => void; free: (id: string) => void } | null>(null);
  useEffect(() => {
    actions.current = {
      route: (id) => {
        if (!edit) setSelected(id);
      },
      free: (id) => {
        const o = open.find((x) => x.id === id);
        if (o) toggle(o);
      },
    };
  });
  useEffect(() => {
    if (!map) return;
    const l = attachRoutesLayer(map, {
      route: (id) => {
        actions.current?.route(id);
      },
      free: (id) => {
        actions.current?.free(id);
      },
    });
    layer.current = l;
    return () => {
      layer.current = null;
      l.remove();
    };
  }, [map]);
  useEffect(() => {
    const draft = edit?.draft;
    layer.current?.setRoutes([
      ...(routes ?? [])
        .filter((r) => r.id !== draft?.id)
        .map((r) => ({
          id: r.id,
          name: r.unit.name,
          active: !draft && r.id === selected,
          path: r.plan?.path ?? null,
          start: r.start?.location ?? null,
          stops: r.stops.map((s) => ({
            location: s.location,
            late: isLate(r, s),
            done: r.started_at !== null && ['left', 'closed'].includes(stopState(s)),
          })),
        })),
      ...(draft
        ? [
            {
              id: draft.id ?? 'draft',
              name: '',
              active: true,
              path: draft.stops.length > 0 ? (preview.preview?.plan?.path ?? null) : null,
              start: draft.start?.location ?? null,
              stops: draft.stops.map((s) => ({
                location: s.location,
                late: preview.stops.get(s.key)?.plan?.late ?? false,
                done: false,
              })),
            },
          ]
        : []),
    ]);
  }, [map, routes, selected, edit, preview]);
  useEffect(() => {
    layer.current?.setFree(
      open.flatMap((o) =>
        canRoute(o) && o.dropoff.location ? [{ id: o.id, location: o.dropoff.location, picked: picked.has(o.id) }] : [],
      ),
    );
  }, [map, open, picked]);
  // Зургийг зөвхөн сонголт солигдох, засвар нээхэд багтаана: засаж байхад үсрэхгүй.
  const fitKey = edit ? `edit ${edit.draft.id ?? ''}` : route ? route.id : routes ? `day ${date ?? ''}` : null;
  const fitTo = useRef<Point[]>([]);
  useEffect(() => {
    const shown = edit && edit.draft.stops.length > 0 ? edit.draft : edit ? null : route;
    fitTo.current = shown
      ? pointsOf(shown)
      : [...(routes ?? []).flatMap(pointsOf), ...open.flatMap((o) => (o.dropoff.location ? [o.dropoff.location] : []))];
  });
  useEffect(() => {
    if (map && fitKey) layer.current?.fit(fitTo.current);
  }, [map, fitKey]);

  const begin = useCallback((draft: Draft) => {
    setSaveError(null);
    setReleased([]);
    setEdit({ draft, base: JSON.stringify(draft) });
  }, []);
  if (block) return <TenantBlockedNotice block={block} />;
  const ready = tz !== null && date !== null && units !== null && places !== null;
  const create = () => {
    if (!date) return;
    const last = routes?.findLast((r) => r.start);
    const chosen = (free?.orders ?? []).filter((o) => picked.has(o.id));
    const draft: Draft = {
      id: null,
      version: null,
      unit_id: '',
      date,
      time: '08:00',
      // Ихэвчлэн нэг агуулахаас гардаг: тухайн өдрийн өмнөх маршрутынхаар бөглөнө.
      start: last?.start ?? null,
      return_to_start: last?.return_to_start ?? false,
      note: '',
      stops: [],
    };
    begin(draft);
    // Сонгосон захиалгууд нь хадгалаагүй өөрчлөлтөд тооцогдоно.
    if (chosen.length > 0) {
      const stops = chosen.reduce<Draft['stops']>((s, o) => addOrder(s, o), []);
      setEdit({ draft: { ...draft, stops }, base: JSON.stringify(draft) });
    }
  };
  const save = () => {
    if (!edit || !tz) return;
    setSaving(true);
    setSaveError(null);
    saveRoute(edit.draft.id, toInput(edit.draft, tz))
      .then(
        (r) => {
          setEdit(null);
          setReleased([]);
          setPicked(new Set());
          setPicker(r.date);
          put(r);
        },
        (err: unknown) => {
          setSaveError(handle(err));
        },
      )
      .finally(() => {
        setSaving(false);
      });
  };
  const changeDate = (d: string) => {
    if (d === '') return;
    setSelected(null);
    setPicker(d);
  };

  return (
    <div className="rt">
      <aside className="ord__panel rt__side" aria-label={tr('Маршрут төлөвлөх')}>
        {edit && ready ? (
          <RouteEditor
            key={edit.draft.id ?? 'new'}
            draft={edit.draft}
            preview={preview}
            units={units}
            places={index}
            free={open}
            more={free?.more ?? false}
            tz={tz}
            saving={saving}
            error={saveError}
            onChange={(draft) => {
              setEdit({ ...edit, draft });
            }}
            onAdd={toggle}
            onRemove={drop}
            onSave={save}
            onCancel={() => {
              guard(() => {
                setEdit(null);
                setReleased([]);
              });
            }}
          />
        ) : route && tz ? (
          <RouteDetail
            key={route.id}
            route={route}
            tz={tz}
            onBack={() => {
              setSelected(null);
            }}
            onEdit={() => {
              if (ready) begin(fromRoute(route, tz));
            }}
            onChanged={put}
            onDeleted={() => {
              setSelected(null);
              refresh();
            }}
            onError={handle}
          />
        ) : (
          <div className="geo__form">
            <header className="geo__head">
              <h1>{tr('Маршрут')}</h1>
              <button type="button" className="nm-btn nm-btn--primary nm-btn--sm" disabled={!ready} onClick={create}>
                {picked.size > 0 ? tr('Маршрут үүсгэх ({0})', String(picked.size)) : tr('Шинэ маршрут')}
              </button>
            </header>
            <div className="geo__fields">
              <div className="rt-date">
                <button
                  type="button"
                  className="nm-btn nm-btn--secondary nm-btn--icon"
                  aria-label={tr('Өмнөх өдөр')}
                  disabled={!date}
                  onClick={() => {
                    if (date) changeDate(shiftDate(date, -1));
                  }}
                >
                  ‹
                </button>
                <input
                  className="nm-input nm-num"
                  type="date"
                  aria-label={tr('Өдөр')}
                  value={date ?? ''}
                  onChange={(e) => {
                    changeDate(e.target.value);
                  }}
                />
                <button
                  type="button"
                  className="nm-btn nm-btn--secondary nm-btn--icon"
                  aria-label={tr('Дараагийн өдөр')}
                  disabled={!date}
                  onClick={() => {
                    if (date) changeDate(shiftDate(date, 1));
                  }}
                >
                  ›
                </button>
                {today && date !== today && (
                  <button
                    type="button"
                    className="nm-btn nm-btn--ghost"
                    onClick={() => {
                      changeDate(today);
                    }}
                  >
                    {tr('Өнөөдөр')}
                  </button>
                )}
              </div>
              {error && (
                <div className="nm-notice nm-notice--danger" role="alert">
                  <div>
                    <div className="nm-notice__title">{tr('Ачаалж чадсангүй')}</div>
                    {error}
                  </div>
                </div>
              )}
              {!routes || !tz ? (
                !error && (
                  <p className="nm-muted" role="status">
                    {tr('Ачаалж байна…')}
                  </p>
                )
              ) : routes.length === 0 ? (
                <p className="nm-muted">
                  {tr('Энэ өдөр маршрут алга. Доорх захиалгуудаас сонгоод «Маршрут үүсгэх» дарна.')}
                </p>
              ) : (
                <ul className="rt-list">
                  {routes.map((r) => (
                    <li key={r.id}>
                      <RouteCard
                        route={r}
                        tz={tz}
                        onOpen={() => {
                          setSelected(r.id);
                        }}
                      />
                    </li>
                  ))}
                </ul>
              )}
              {free && tz && (
                <section className="ord-sec">
                  <h3>
                    {tr('Оноогоогүй захиалга')} <span className="nm-count">{free.orders.length}</span>
                  </h3>
                  <FreeOrders
                    orders={free.orders}
                    more={free.more}
                    tz={tz}
                    picked={picked}
                    adding={false}
                    onToggle={toggle}
                  />
                </section>
              )}
            </div>
          </div>
        )}
      </aside>
      <div className="rt__map" role="region" aria-label={tr('Маршрутын газрын зураг')}>
        <MongoliaMap show3DButton={false} onReady={setMap} />
      </div>
      {leaving && (
        <LeaveDialog
          onStay={() => {
            setLeaving(null);
          }}
          onLeave={() => {
            leaving();
            setLeaving(null);
          }}
        />
      )}
    </div>
  );
}

function RouteCard({ route: r, tz, onOpen }: { route: Route; tz: string; onOpen: () => void }) {
  const drops = r.stops.flatMap((s) => s.orders).filter((o) => o.action === 'dropoff');
  const done = drops.filter((o) => o.status === 'delivered').length;
  const failed = drops.filter((o) => o.status === 'failed').length;
  const late = r.stops.filter((s) => isLate(r, s)).length;
  const next = nextStop(r);
  return (
    <button type="button" className="rt-card" onClick={onOpen}>
      <span className="rt-card__head">
        <span className="nm-strong">{r.unit.name}</span>
        <RouteStatus status={r.status} />
      </span>
      <span className="nm-num">
        {[
          `${clock(r.start_at, r.date, tz)}${r.plan ? `–${clock(r.plan.end_at, r.date, tz)}` : ''}`,
          tr('{0} цэг#маршрут', String(r.stops.length)),
          r.plan && km(r.plan.distance_m),
        ]
          .filter(Boolean)
          .join(' · ')}
      </span>
      {r.status !== 'planned' && (
        <span className="nm-muted nm-num">
          {tr('{0}/{1} хүргэсэн{2}', done, drops.length, failed > 0 && tr(' · {0} амжилтгүй', String(failed)))}
        </span>
      )}
      {next?.eta && (
        <span className={`rt-card__next nm-num${r.eta?.stale ? ' nm-muted' : ''}`}>
          <span className="ord-clip">{tr('Дараагийн: {0}', next.name ?? next.address)}</span>
          <span className="nm-strong">{etaText(next.eta.arrive_at, next.eta.range, { date: r.date, tz })}</span>
        </span>
      )}
      {late > 0 && r.status !== 'done' && <span className="ord-late">{tr('{0} цэгт хоцорно', late)}</span>}
      {r.plan_error && <span className="ord-warn">{tr('Зам, цаг тооцоогүй')}</span>}
    </button>
  );
}
