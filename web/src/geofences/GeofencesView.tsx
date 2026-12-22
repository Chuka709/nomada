'use client';
// Геозон (дизайн систем: ScreenGeofence, загвар P6): зүүн самбарт жагсаалт эсвэл засварлагч, баруун талд газрын зураг.
// Засах эрхгүй (`geofences.edit`) хэрэглэгч зөвхөн харна.
import type { Map as MlMap } from 'maplibre-gl';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import MongoliaMap from '@/map/MongoliaMap';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { toLogin } from '@/shell/to-login';
import { useModal } from '@/ui/use-modal';
import { type TenantBlock, TenantBlockedError } from '@/units/load-states';
import {
  canEditGeofences,
  DEFAULT_COLOR,
  deleteGeofence,
  type Geofence,
  GeofencesError,
  KIND_LABEL,
  listGeofences,
  matchGeofences,
} from './geofence-api';
import { attachGeofenceLayer, type GeofenceLayer } from './geofence-layer';
import GeofenceEditor from './GeofenceEditor';
import { formatArea, formatLength, geofenceBounds, pathLength, ringArea } from './geometry';

type Load = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready' };
type Mode = { type: 'list' } | { type: 'edit'; geofence: Geofence | null };

/** Жагсаалтад нэг дор зурах мөр: 10 000 геозонтой ч хурдан; үлдсэнийг хайлтаар нарийсгана. */
const VISIBLE_ROWS = 200;

function summary(g: Geofence): string {
  const geo = g.geometry;
  switch (geo.type) {
    case 'Point':
      return `${KIND_LABEL.circle} · радиус ${formatLength(g.radius_m ?? 0)}`;
    case 'LineString':
      return `${KIND_LABEL.corridor} · ${formatLength(pathLength(geo.coordinates, false))}, өргөн ${formatLength(g.width_m ?? 0)}`;
    case 'Polygon':
    case 'MultiPolygon': {
      // Гадна хүрээнээс нүхийг хасна.
      const polys = geo.type === 'Polygon' ? [geo.coordinates] : geo.coordinates;
      const area = polys.reduce((n, p) => n + p.reduce((a, r, i) => a + (i === 0 ? 1 : -1) * ringArea(r), 0), 0);
      return `${KIND_LABEL.polygon} · ${formatArea(area)}`;
    }
  }
}

export default function GeofencesView() {
  const [map, setMap] = useState<MlMap | null>(null);
  const [list, setList] = useState<Geofence[]>([]);
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [blocked, setBlocked] = useState<TenantBlock | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>({ type: 'list' });
  const [deleting, setDeleting] = useState<Geofence | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const layer = useRef<GeofenceLayer | null>(null);
  const rows = useRef<HTMLUListElement>(null);

  const messageOf = useCallback((err: unknown): string => {
    if (err instanceof TenantBlockedError) {
      setBlocked(err.block);
      return '';
    }
    if (err instanceof GeofencesError) {
      if (err.status === 401) toLogin();
      return err.message;
    }
    return 'Алдаа гарлаа. Дахин оролдоно уу';
  }, []);
  const loaded = useCallback((l: Geofence[]) => {
    setList(l);
    setLoad({ state: 'ready' });
  }, []);
  const failed = useCallback(
    (err: unknown) => {
      setLoad({ state: 'error', message: messageOf(err) });
    },
    [messageOf],
  );

  useEffect(() => {
    let cancelled = false;
    listGeofences().then(
      (l) => {
        if (!cancelled) loaded(l);
      },
      (err: unknown) => {
        if (!cancelled) failed(err);
      },
    );
    void canEditGeofences().then((ok) => {
      if (!cancelled) setCanEdit(ok);
    });
    return () => {
      cancelled = true;
    };
  }, [loaded, failed]);

  const editing = mode.type === 'edit';
  // Засаж буй геозоныг засварлагчийн давхарга зурна. Засах үед бусад геозон дарагдахгүй (зураг зурахад саад болно).
  const editingId = mode.type === 'edit' ? mode.geofence?.id : undefined;
  useEffect(() => {
    if (!map) return;
    const l = attachGeofenceLayer(
      map,
      editing
        ? undefined
        : (id) => {
            setSelected(id);
          },
    );
    layer.current = l;
    return () => {
      layer.current = null;
      l.detach();
    };
  }, [map, editing]);
  useEffect(() => {
    layer.current?.setData(list.filter((g) => g.id !== editingId));
  }, [map, editing, list, editingId]);
  useEffect(() => {
    layer.current?.setSelected(selected);
    rows.current?.querySelector('[aria-expanded="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [map, editing, selected]);

  const focus = useCallback(
    (g: Geofence) => {
      const b = geofenceBounds(g);
      if (b) map?.fitBounds(b, { padding: 80, maxZoom: 16, duration: 600 });
    },
    [map],
  );
  // Эхний ачаалалд бүх геозоныг багтаана.
  const fitted = useRef(false);
  useEffect(() => {
    if (!map || fitted.current || list.length === 0) return;
    fitted.current = true;
    let all = null as ReturnType<typeof geofenceBounds>;
    for (const g of list) {
      const b = geofenceBounds(g);
      if (!b) continue;
      all = all
        ? [
            [Math.min(all[0][0], b[0][0]), Math.min(all[0][1], b[0][1])],
            [Math.max(all[1][0], b[1][0]), Math.max(all[1][1], b[1][1])],
          ]
        : b;
    }
    if (all) map.fitBounds(all, { padding: 60, maxZoom: 14, duration: 0 });
  }, [map, list]);

  const found = useMemo(() => matchGeofences(list, query), [list, query]);
  // Газрын зургаас сонгосон нь эхний мөрүүдэд багтаагүй бол дээр нь гаргана.
  const shown = useMemo(() => {
    const top = found.slice(0, VISIBLE_ROWS);
    const sel = selected === null || top.some((g) => g.id === selected) ? null : list.find((g) => g.id === selected);
    return sel ? [sel, ...top] : top;
  }, [found, list, selected]);

  const onReady = useCallback((m: MlMap) => {
    setMap(m);
  }, []);
  const closeEditor = useCallback(() => {
    setMode({ type: 'list' });
  }, []);
  const closeDelete = useCallback(() => {
    setDeleting(null);
  }, []);
  const edit = (g: Geofence | null) => {
    setNotice(null);
    if (g) focus(g);
    else setSelected(null);
    setMode({ type: 'edit', geofence: g });
  };

  if (blocked) return <TenantBlockedNotice block={blocked} />;

  return (
    <div className="geo">
      <aside className="geo__side" aria-label="Геозон">
        {mode.type === 'edit' ? (
          <GeofenceEditor
            key={mode.geofence?.id ?? 'new'}
            geofence={mode.geofence}
            map={map}
            onError={messageOf}
            onCancel={closeEditor}
            onSaved={(g) => {
              setList((l) => [...l.filter((x) => x.id !== g.id), g]);
              setNotice(mode.geofence ? `«${g.name}» хадгалагдлаа` : `«${g.name}» геозон нэмэгдлээ`);
              setQuery('');
              setSelected(g.id);
              closeEditor();
            }}
          />
        ) : (
          <>
            <header className="geo__head">
              <h1>Геозон {load.state === 'ready' && <span className="nm-muted nm-num">{list.length}</span>}</h1>
              {canEdit && load.state === 'ready' && (
                <button
                  type="button"
                  className="nm-btn nm-btn--primary nm-btn--sm"
                  disabled={!map}
                  onClick={() => {
                    edit(null);
                  }}
                >
                  Шинэ геозон
                </button>
              )}
            </header>
            <p className="geo__notice" role="status" aria-live="polite">
              {notice}
            </p>
            {load.state === 'loading' && <p className="nm-muted geo__pad">Ачаалж байна…</p>}
            {load.state === 'error' && (
              <div className="nm-empty" role="alert">
                <p>{load.message}</p>
                <button
                  type="button"
                  className="nm-btn nm-btn--secondary nm-btn--sm"
                  onClick={() => {
                    setLoad({ state: 'loading' });
                    listGeofences().then(loaded, failed);
                  }}
                >
                  Дахин оролдох
                </button>
              </div>
            )}
            {load.state === 'ready' && list.length === 0 && (
              <div className="nm-empty">
                <p className="nm-strong">Геозон алга</p>
                <p className="nm-muted">
                  {canEdit
                    ? 'Агуулах, уурхай, тогтмол зам зэрэг хяналт хэрэгтэй газраа газрын зураг дээр зурна уу.'
                    : 'Байгууллагын эзэн, паркийн менежер эсвэл диспетчер геозон үүсгэж болно.'}
                </p>
              </div>
            )}
            {load.state === 'ready' && list.length > 0 && (
              <>
                <div className="geo__pad">
                  <input
                    type="search"
                    className="nm-input"
                    placeholder="Нэр, кодоор хайх"
                    aria-label="Геозон хайх"
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setSelected(null);
                    }}
                  />
                </div>
                <ul className="geo__list" ref={rows}>
                  {shown.map((g) => {
                    const open = g.id === selected;
                    return (
                      <li key={g.id} className={open ? 'is-open' : undefined}>
                        <button
                          type="button"
                          className="geo__row"
                          aria-expanded={open}
                          onClick={() => {
                            setSelected(open ? null : g.id);
                            if (!open) focus(g);
                          }}
                        >
                          <span
                            className="geo__dot"
                            style={{ background: g.color ?? DEFAULT_COLOR }}
                            aria-hidden="true"
                          />
                          <span className="geo__name">{g.name}</span>
                          <span className="geo__meta nm-num">{summary(g)}</span>
                        </button>
                        {open && (
                          <div className="geo__more">
                            {g.description && <p>{g.description}</p>}
                            {g.external_id && (
                              <p className="nm-muted">
                                Код: <code>{g.external_id}</code>
                              </p>
                            )}
                            {canEdit && (
                              <div className="geo__actions">
                                <button
                                  type="button"
                                  className="nm-btn nm-btn--secondary nm-btn--sm"
                                  disabled={!map}
                                  onClick={() => {
                                    edit(g);
                                  }}
                                >
                                  Засах
                                </button>
                                <button
                                  type="button"
                                  className="nm-btn nm-btn--ghost nm-btn--sm geo__del"
                                  onClick={() => {
                                    setNotice(null);
                                    setDeleting(g);
                                  }}
                                >
                                  Устгах
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
                {found.length === 0 && <p className="nm-muted geo__pad">«{query.trim()}» нэртэй геозон олдсонгүй</p>}
                {found.length > VISIBLE_ROWS && (
                  <p className="nm-muted geo__pad">
                    {found.length}-аас эхний {VISIBLE_ROWS}. Хайлтаар нарийсгана уу.
                  </p>
                )}
              </>
            )}
          </>
        )}
      </aside>
      <div className="geo__map">
        <MongoliaMap onReady={onReady} />
      </div>
      {deleting && (
        <DeleteDialog
          geofence={deleting}
          onClose={closeDelete}
          onError={messageOf}
          onDone={() => {
            setList((l) => l.filter((x) => x.id !== deleting.id));
            setSelected(null);
            setNotice(`«${deleting.name}» геозоныг устгалаа`);
            closeDelete();
          }}
        />
      )}
    </div>
  );
}

function DeleteDialog({
  geofence,
  onClose,
  onDone,
  onError,
}: {
  geofence: Geofence;
  onClose: () => void;
  onDone: () => void;
  onError: (err: unknown) => string;
}) {
  const ref = useModal(onClose);
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <dialog ref={ref} className="nm-dialog uf-dialog" role="alertdialog" aria-labelledby={titleId}>
      <div className="nm-dialog__body">
        <h2 className="nm-dialog__title" id={titleId}>
          «{geofence.name}» геозоныг устгах уу?
        </h2>
        <p className="nm-muted">Буцаах боломжгүй.</p>
        {error && (
          <p className="uf-dialog__error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="nm-dialog__footer">
        <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose} autoFocus>
          Болих
        </button>
        <button
          type="button"
          className="nm-btn nm-btn--danger"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            deleteGeofence(geofence.id).then(onDone, (err: unknown) => {
              // Өөр хэрэглэгч аль хэдийн устгасан — үр дүн ижил.
              if (err instanceof GeofencesError && err.status === 404) {
                onDone();
                return;
              }
              setError(onError(err));
              setBusy(false);
            });
          }}
        >
          {busy ? 'Устгаж байна…' : 'Устгах'}
        </button>
      </div>
    </dialog>
  );
}
