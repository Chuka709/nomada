'use client';
// Газрын зураг дээр бүртгэдэг зүйлсийн (геозон, цэг) хуудас, дизайн P6: зүүн самбарт жагсаалт эсвэл засварлагч,
// баруун талд газрын зураг.
// Засах эрхгүй (`geofences.edit`) хэрэглэгч зөвхөн харна.
import { t } from '@/i18n/t';
import type { Map as MlMap } from 'maplibre-gl';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import MongoliaMap from '@/map/MongoliaMap';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { toLogin } from '@/shell/to-login';
import { useModal } from '@/ui/use-modal';
import { type TenantBlock, TenantBlockedError } from '@/units/load-states';
import { canEditGeofences, DEFAULT_COLOR, type Geofence, GeofencesError } from './geofence-api';
import {
  ALL,
  type GeofenceGroup,
  groupCounts,
  inGroup,
  listGeofenceGroups,
  NONE,
  validFilter,
} from './geofence-groups-api';
import { attachGeofenceLayer, type GeofenceLayer } from './geofence-layer';
import { geofenceBounds } from './geometry';
import GroupsDialog from './GroupsDialog';
import ImportPanel, { type ImportTarget } from './ImportPanel';

type Load = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready' };
type Mode<T> = { type: 'list' } | { type: 'import' } | { type: 'edit'; item: T | null };

export interface MapItem {
  id: string;
  name: string;
  external_id?: string | null | undefined;
  color?: string | null | undefined;
  description?: string | null | undefined;
}
export interface EditorProps<T> {
  item: T | null;
  map: MlMap | null;
  groups: readonly GeofenceGroup[];
  onCancel: () => void;
  onSaved: (item: T) => void;
  onError: (err: unknown) => string;
}
/** Геозон ба цэгийн ялгаа. Модулийн түвшний тогтмол объект байна (effect-ийн хамаарал). */
export interface MapItemType<T extends MapItem> {
  prefix: 'geofences' | 'places';
  title: string;
  newLabel: string;
  empty: string;
  list: () => Promise<T[]>;
  remove: (id: string) => Promise<void>;
  match: (list: readonly T[], q: string) => T[];
  /** Бүлэгтэй төрөл (`/v1/geofence-groups`); гишүүнчлэл нь `overlay(item).groups`. */
  grouped?: boolean;
  /** Газрын зурагт зурах хэлбэр. */
  overlay: (item: T) => Geofence;
  summary: (item: T) => string;
  searchLabel: string;
  details?: (item: T, canEdit: boolean) => ReactNode;
  Editor: (props: EditorProps<T>) => ReactNode;
  /** Файлаас уншсан нэг багцыг бүртгэнэ (бүгд эсвэл юу ч үгүй). */
  toImport: ImportTarget<T>;
}

/** Жагсаалтад нэг дор зурах мөр: 10 000 геозонтой ч хурдан; үлдсэнийг хайлтаар нарийсгана. */
const VISIBLE_ROWS = 200;

export function MapItemsView<T extends MapItem>({ type }: { type: MapItemType<T> }) {
  const { Editor } = type;
  const [map, setMap] = useState<MlMap | null>(null);
  const [list, setList] = useState<T[]>([]);
  // null — бүлэггүй төрөл эсвэл ачаалагдаагүй: бүлгийн хэсэг харагдахгүй, бусад нь ажиллана.
  const [groups, setGroups] = useState<GeofenceGroup[] | null>(null);
  const [picked, setPicked] = useState(ALL);
  const [managing, setManaging] = useState(false);
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [blocked, setBlocked] = useState<TenantBlock | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode<T>>({ type: 'list' });
  const [deleting, setDeleting] = useState<T | null>(null);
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
    return t('Алдаа гарлаа. Дахин оролдоно уу');
  }, []);
  const loaded = useCallback((l: T[]) => {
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
    type.list().then(
      (l) => {
        if (!cancelled) loaded(l);
      },
      (err: unknown) => {
        if (!cancelled) failed(err);
      },
    );
    if (type.grouped) {
      listGeofenceGroups().then(
        (g) => {
          if (!cancelled) setGroups(g);
        },
        (err: unknown) => {
          console.warn('Геозоны бүлэг ачаалагдсангүй:', err);
        },
      );
    }
    void canEditGeofences().then((ok) => {
      if (!cancelled) setCanEdit(ok);
    });
    return () => {
      cancelled = true;
    };
  }, [type, loaded, failed]);

  const filter = validFilter(picked, groups ?? []);
  const all = useMemo(() => list.map((x) => type.overlay(x)), [list, type]);
  const overlays = useMemo(() => all.filter((o) => inGroup(o.groups, filter)), [all, filter]);
  const counts = useMemo(() => groupCounts(all), [all]);
  const editing = mode.type !== 'list';
  // Засаж буй геозоныг засварлагчийн давхарга зурна. Засах үед бусад геозон дарагдахгүй (зураг зурахад саад болно).
  const editingId = mode.type === 'edit' ? mode.item?.id : undefined;
  useEffect(() => {
    if (!map) return;
    const l = attachGeofenceLayer(map, {
      prefix: type.prefix,
      dots: type.prefix === 'places',
      onClick: editing
        ? undefined
        : (id) => {
            setSelected(id);
          },
    });
    layer.current = l;
    return () => {
      layer.current = null;
      l.detach();
    };
  }, [map, editing, type]);
  useEffect(() => {
    layer.current?.setData(overlays.filter((g) => g.id !== editingId));
  }, [map, editing, overlays, editingId, type]);
  useEffect(() => {
    layer.current?.setSelected(selected);
    rows.current?.querySelector('[aria-expanded="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [map, editing, selected]);

  const focus = useCallback(
    (g: T) => {
      const b = geofenceBounds(type.overlay(g));
      if (b) map?.fitBounds(b, { padding: 80, maxZoom: 16, duration: 600 });
    },
    [map, type],
  );
  // Эхний ачаалалд бүх геозоныг багтаана.
  const fitted = useRef(false);
  useEffect(() => {
    if (!map || fitted.current || load.state !== 'ready') return;
    fitted.current = true;
    let box = null as ReturnType<typeof geofenceBounds>;
    // Зураг бэлэн болохоос өмнө мөр сонгосон бол зөвхөн түүнийг.
    const picked = overlays.filter((g) => g.id === selected);
    for (const g of picked.length > 0 ? picked : overlays) {
      const b = geofenceBounds(g);
      if (!b) continue;
      box = box
        ? [
            [Math.min(box[0][0], b[0][0]), Math.min(box[0][1], b[0][1])],
            [Math.max(box[1][0], b[1][0]), Math.max(box[1][1], b[1][1])],
          ]
        : b;
    }
    if (box) map.fitBounds(box, { padding: 60, maxZoom: picked.length > 0 ? 16 : 14, duration: 0 });
  }, [map, overlays, load.state, selected]);

  const found = useMemo(
    () => type.match(filter === ALL ? list : list.filter((x) => inGroup(type.overlay(x).groups, filter)), query),
    [type, list, query, filter],
  );
  // Газрын зургаас сонгосон нь эхний мөрүүдэд багтаагүй бол дээр нь гаргана.
  const shown = useMemo(() => {
    const top = found.slice(0, VISIBLE_ROWS);
    const sel = selected === null || top.some((g) => g.id === selected) ? null : list.find((g) => g.id === selected);
    return sel ? [sel, ...top] : top;
  }, [found, list, selected]);

  const onReady = useCallback((m: MlMap) => {
    setMap(m);
  }, []);
  const added = useCallback((items: T[]) => {
    setList((l) => [...l, ...items]);
  }, []);
  const closeEditor = useCallback(() => {
    setMode({ type: 'list' });
  }, []);
  const closeDelete = useCallback(() => {
    setDeleting(null);
  }, []);
  const closeGroups = useCallback(() => {
    setManaging(false);
  }, []);
  // Гишүүнчлэл геозон бүрд байдаг тул хоёуланг дахин татна.
  const reloadGroups = useCallback(async (): Promise<void> => {
    const [g, l] = await Promise.all([listGeofenceGroups(), type.list()]);
    setGroups(g);
    setList(l);
  }, [type]);
  const edit = (g: T | null) => {
    setNotice(null);
    if (g) focus(g);
    else setSelected(null);
    setMode({ type: 'edit', item: g });
  };

  if (blocked) return <TenantBlockedNotice block={blocked} />;

  return (
    <div className="geo">
      <aside className="geo__side" aria-label={type.title}>
        {mode.type === 'edit' ? (
          <Editor
            key={mode.item?.id ?? 'new'}
            item={mode.item}
            map={map}
            groups={groups ?? []}
            onError={messageOf}
            onCancel={closeEditor}
            onSaved={(g) => {
              setList((l) => [...l.filter((x) => x.id !== g.id), g]);
              setNotice(mode.item ? t('«{0}» хадгалагдлаа', g.name) : t('«{0}» нэмэгдлээ', g.name));
              setQuery('');
              if (!inGroup(type.overlay(g).groups, filter)) setPicked(ALL);
              setSelected(g.id);
              closeEditor();
            }}
          />
        ) : mode.type === 'import' ? (
          <ImportPanel
            target={type.toImport}
            existing={list}
            groups={groups ?? []}
            map={map}
            onError={messageOf}
            onAdded={added}
            onClose={(reload) => {
              if (reload) {
                setLoad({ state: 'loading' });
                type.list().then(loaded, failed);
              }
              closeEditor();
            }}
          />
        ) : (
          <>
            <header className="geo__head">
              <h1>
                {type.title} {load.state === 'ready' && <span className="nm-muted nm-num">{list.length}</span>}
              </h1>
              {canEdit && load.state === 'ready' && (
                <span className="geo__headbtns">
                  <button
                    type="button"
                    className="nm-btn nm-btn--secondary nm-btn--sm"
                    disabled={!map}
                    title={t('KML, KMZ, GeoJSON файлаас нэмэх')}
                    onClick={() => {
                      setNotice(null);
                      setSelected(null);
                      setPicked(ALL);
                      setMode({ type: 'import' });
                    }}
                  >
                    {t('Импорт')}
                  </button>
                  <button
                    type="button"
                    className="nm-btn nm-btn--primary nm-btn--sm"
                    disabled={!map}
                    onClick={() => {
                      edit(null);
                    }}
                  >
                    {type.newLabel}
                  </button>
                </span>
              )}
            </header>
            <p className="geo__notice" role="status" aria-live="polite">
              {notice}
            </p>
            {load.state === 'loading' && <p className="nm-muted geo__pad">{t('Ачаалж байна…')}</p>}
            {load.state === 'error' && (
              <div className="nm-empty" role="alert">
                <p>{load.message}</p>
                <button
                  type="button"
                  className="nm-btn nm-btn--secondary nm-btn--sm"
                  onClick={() => {
                    setLoad({ state: 'loading' });
                    type.list().then(loaded, failed);
                  }}
                >
                  {t('Дахин оролдох')}
                </button>
              </div>
            )}
            {load.state === 'ready' && list.length === 0 && (
              <div className="nm-empty">
                <p className="nm-strong">{t('{0} алга', type.title)}</p>
                <p className="nm-muted">
                  {canEdit ? type.empty : t('Байгууллагын эзэн, паркийн менежер эсвэл диспетчер нэмж болно.')}
                </p>
              </div>
            )}
            {load.state === 'ready' && list.length > 0 && (
              <>
                <div className="geo__pad">
                  <input
                    type="search"
                    className="nm-input"
                    placeholder={type.searchLabel}
                    aria-label={type.searchLabel}
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setSelected(null);
                    }}
                  />
                  {groups && (groups.length > 0 || canEdit) && (
                    <div className="geo-groups__bar">
                      {groups.length > 0 && (
                        <select
                          className="nm-select"
                          aria-label={t('Бүлгээр шүүх')}
                          value={filter}
                          onChange={(e) => {
                            setPicked(e.target.value);
                            setSelected(null);
                          }}
                        >
                          <option value={ALL}>{t('Бүх бүлэг')}</option>
                          {groups.map((g) => (
                            <option key={g.id} value={g.id}>
                              {g.name} ({counts.get(g.id) ?? 0})
                            </option>
                          ))}
                          <option value={NONE}>{t('Бүлэггүй ({0})', counts.get(NONE) ?? 0)}</option>
                        </select>
                      )}
                      {canEdit && (
                        <button
                          type="button"
                          className="nm-btn nm-btn--ghost nm-btn--sm"
                          onClick={() => {
                            setManaging(true);
                          }}
                        >
                          {groups.length > 0 ? t('Бүлгүүд') : t('Бүлэг үүсгэх')}
                        </button>
                      )}
                    </div>
                  )}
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
                            style={{ background: type.overlay(g).color ?? DEFAULT_COLOR }}
                            aria-hidden="true"
                          />
                          <span className="geo__name">{g.name}</span>
                          <span className="geo__meta nm-num">{type.summary(g)}</span>
                        </button>
                        {open && (
                          <div className="geo__more">
                            {type.details?.(g, canEdit)}
                            <GroupTags ids={type.overlay(g).groups} groups={groups} />
                            {g.description && <p>{g.description}</p>}
                            {g.external_id && (
                              <p className="nm-muted">
                                {t('Код:')} <code>{g.external_id}</code>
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
                                  {t('Засах')}
                                </button>
                                <button
                                  type="button"
                                  className="nm-btn nm-btn--ghost nm-btn--sm geo__del"
                                  onClick={() => {
                                    setNotice(null);
                                    setDeleting(g);
                                  }}
                                >
                                  {t('Устгах')}
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
                {found.length === 0 && (
                  <p className="nm-muted geo__pad">
                    {query.trim() ? t('«{0}» олдсонгүй', query.trim()) : t('Энэ бүлэгт геозон алга')}
                  </p>
                )}
                {found.length > VISIBLE_ROWS && (
                  <p className="nm-muted geo__pad">
                    {t('{0}-аас эхний {1}. Хайлтаар нарийсгана уу.', found.length, VISIBLE_ROWS)}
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
      {managing && groups && (
        <GroupsDialog
          groups={groups}
          geofences={all}
          onError={messageOf}
          onChanged={reloadGroups}
          onClose={closeGroups}
        />
      )}
      {deleting && (
        <DeleteDialog
          name={deleting.name}
          remove={() => type.remove(deleting.id)}
          onClose={closeDelete}
          onError={messageOf}
          onDone={() => {
            setList((l) => l.filter((x) => x.id !== deleting.id));
            setSelected(null);
            setNotice(t('«{0}» устгагдлаа', deleting.name));
            closeDelete();
          }}
        />
      )}
    </div>
  );
}

function GroupTags({ ids, groups }: { ids: Geofence['groups']; groups: readonly GeofenceGroup[] | null }) {
  const names = (groups ?? []).filter((g) => ids?.includes(g.id));
  if (names.length === 0) return null;
  return (
    <p className="geo-groups__tags">
      {names.map((g) => (
        <span key={g.id} className="nm-tag">
          {g.name}
        </span>
      ))}
    </p>
  );
}

function DeleteDialog({
  name,
  remove,
  onClose,
  onDone,
  onError,
}: {
  name: string;
  remove: () => Promise<void>;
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
          {t('«{0}» — устгах уу?', name)}
        </h2>
        <p className="nm-muted">{t('Буцаах боломжгүй.')}</p>
        {error && (
          <p className="uf-dialog__error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="nm-dialog__footer">
        <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose} autoFocus>
          {t('Болих')}
        </button>
        <button
          type="button"
          className="nm-btn nm-btn--danger"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            remove().then(onDone, (err: unknown) => {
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
          {busy ? t('Устгаж байна…') : t('Устгах')}
        </button>
      </div>
    </dialog>
  );
}
