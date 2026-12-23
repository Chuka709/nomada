'use client';
// Суурь газрын зураг + машины давхарга. Эхний төлөвийг `/api/v1/states`-оос татаж store-д хийнэ; газрын
// зураг store-ийг шууд сонсоно. Дараа нь Centrifugo-гоор шинэчлэлийг багцалж store руу; бодит цаг байхгүй үед
// 10 сек тутмын polling (docs/12). React state-д зөвхөн тоо, холболтын төлөв ба алдааны мессеж.
import type { Map as MlMap } from 'maplibre-gl';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { GeofenceToggle } from '@/geofences/GeofenceToggle';
import MongoliaMap from '@/map/MongoliaMap';
import { connectRealtime, type RealtimeStatus } from '@/realtime/connect';
import { createPollFallback } from '@/realtime/poll-fallback';
import { AuthRequiredError, loadAllStates, type TenantBlock, TenantBlockedError } from './load-states';
import { IfModule } from '@/shell/ModuleGate';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { toLogin } from '@/shell/to-login';
import { type Pick, togglePick } from '@/track/compare';
import ComparePanel from '@/track/ComparePanel';
import TrackPanel from '@/track/TrackPanel';
import { followUnit, mapOffset } from './follow';
import { loadAllUnits } from './unit-info';
import UnitPanel from './UnitPanel';
import UnitSidebar from './UnitSidebar';
import { attachUnitsLayer, type UnitsLayer, type UnitsView } from './units-layer';
import { countUnits, createUnitsStore } from './units-store';

// Газрын зургийн сонголтууд хөтөчид (localStorage). Сервер дээр үргэлж анхдагч утга — hydration-ийн дараа
// хадгалсныг уншина.
const VIEW_KEY = 'nomada.map.view';
const CLUSTER_KEY = 'nomada.map.cluster';
const LIST_KEY = 'nomada.map.list';
/** app.css-ийн утасны хязгаар: жагсаалт газрын зургийг бүрэн халхална. */
const NARROW = '(max-width: 640px)';
const prefListeners = new Set<() => void>();
const readPref = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};
const readView = (): UnitsView => (readPref(VIEW_KEY) === 'status' ? 'status' : 'type');
/** Анхдагчаар асаалттай — зөвхөн хэрэглэгч унтраасан бол `off`. */
const readClustered = (): boolean => readPref(CLUSTER_KEY) !== 'off';
/** Сонгоогүй бол зөвхөн өргөн дэлгэцэд нээлттэй. */
const readListOpen = (): boolean => {
  const v = readPref(LIST_KEY);
  return v === null ? window.innerWidth >= 1200 : v === 'on';
};
const subscribePrefs = (cb: () => void): (() => void) => {
  prefListeners.add(cb);
  return () => prefListeners.delete(cb);
};
const writePref = (key: string, value: string): void => {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Хувийн горимд хадгалахгүй байж болно.
  }
  for (const cb of prefListeners) cb();
};

const LIVE_LABEL: Record<RealtimeStatus, string> = {
  connecting: 'бодит цаг: холбогдож байна…',
  live: 'бодит цаг ●',
  reconnecting: 'бодит цаг: дахин холбогдож байна…',
  forbidden: 'бодит цагийн шинэчлэлгүй (эрх хүрэхгүй)',
  error: 'бодит цаг тасарсан',
};
/** Бодит цаг байхгүй (polling ажиллаж буй) үед төлөвийн мөрөнд нэмнэ. */
const POLLING_LABEL = ' — 10 сек тутам шинэчилнэ';
/** Эхний холболтоос бусад бүх «live биш» төлөвт polling (эрхгүй ч гэсэн — эхний төлөв хуучрахгүй). */
const needsPolling = (s: RealtimeStatus): boolean => s !== 'live' && s !== 'connecting';

const EXPIRE_EVERY_MS = 30_000;

export default function UnitsMap({ initialUnit = null }: { initialUnit?: string | null }) {
  const [store] = useState(createUnitsStore);
  const layer = useRef<UnitsLayer | undefined>(undefined);
  // «Төрөл» (өнгөт icon) эсвэл «Төлөв» — хэрэглэгчийн сонголт хөтөчид хадгалагдана.
  const view = useSyncExternalStore(subscribePrefs, readView, () => 'type' as const);
  const clustered = useSyncExternalStore(subscribePrefs, readClustered, () => true);
  const listOpen = useSyncExternalStore(subscribePrefs, readListOpen, () => false);
  const [infoFailed, setInfoFailed] = useState(false);
  const visible = useRef<ReadonlySet<string> | null>(null);
  const [summary, setSummary] = useState<string>('Машинуудыг ачаалж байна…');
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<TenantBlock | null>(null);
  const [live, setLive] = useState<RealtimeStatus | null>(null);
  const [polling, setPolling] = useState(false);
  // Сонгосон машин (зөвхөн ID — байршлыг самбар өөрөө store-оос уншина).
  const [selected, setSelected] = useState<string | null>(initialUnit);
  // «Явсан зам» холбоосоор ирсэн бол тоглуулагч шууд нээлттэй.
  const [trackOpen, setTrackOpen] = useState(initialUnit !== null);
  const [following, setFollowing] = useState(false);
  // Зам харьцуулах горим: сонгосон машинууд; null — ердийн горим.
  const [picks, setPicks] = useState<readonly Pick[] | null>(null);
  const comparing = useRef(false);
  useEffect(() => {
    comparing.current = picks !== null;
  }, [picks]);
  /** Газрын зураг ба жагсаалтаас сонгоход нийтлэг: харьцуулах горимд нэмнэ/хасна. */
  const select = useCallback((unitId: string) => {
    if (comparing.current) setPicks((cur) => cur && togglePick(cur, unitId));
    else setSelected(unitId);
  }, []);
  // Трекийн давхаргад газрын зураг хэрэгтэй (onReady-ээс).
  const [map, setMap] = useState<MlMap | null>(null);

  // Компонент амьд эсэх: map-ийн `onReady` → async import дуусахаас өмнө unmount болбол (map устсан) давхарга нэмэхгүй.
  const alive = useRef(false);

  useEffect(() => {
    let cancelled = false;
    let disconnect: (() => void) | undefined;
    alive.current = true;
    // Мессеж ирэхээ больсон машиныг хугацаагаар `offline` болгоно (API-тай ижил 15 мин).
    const sweep = setInterval(() => {
      store.getState().expire(Date.now());
    }, EXPIRE_EVERY_MS);
    const poll = createPollFallback(store, toLogin);
    // Бүртгэл (нэр, icon, өнгө) — амжилтгүй бол анхдагч icon/өнгөөр үргэлжилнэ, газрын зургийг зогсоохгүй.
    let statesLoaded = false;
    // Бүртгэл ба төлөвийн аль нь ч түрүүлж ирж болно — хоёуланд нь дахин тоолно.
    const recount = (): void => {
      if (!statesLoaded) return;
      const { units, info } = store.getState();
      const { total, placed } = countUnits(units, info);
      setSummary(`${String(total)} машин, ${String(placed)} нь газрын зураг дээр`);
    };
    loadAllUnits()
      .then((list) => {
        if (cancelled) return;
        store.getState().setInfo(list);
        recount();
      })
      .catch((err: unknown) => {
        if (!cancelled) setInfoFailed(true);
        if (!cancelled && !(err instanceof AuthRequiredError) && !(err instanceof TenantBlockedError)) {
          console.warn('Машинуудын бүртгэл ачаалагдсангүй — анхдагч icon-оор харуулна:', err);
        }
      });
    const onStatus = (s: RealtimeStatus): void => {
      if (cancelled) return;
      setLive(s);
      if (needsPolling(s)) poll.start();
      else poll.stop();
      setPolling(poll.active);
    };
    loadAllStates()
      .then(({ states, rejected }) => {
        if (cancelled) return;
        store.getState().replaceAll(states);
        statesLoaded = true;
        recount();
        if (rejected > 0) console.warn(`${String(rejected)} машины төлөв хэлбэр буруу тул алгассан`);
        // Эхний төлөвийн дараа: эрт ирсэн шинэчлэлийг replaceAll дарахгүй.
        // Бодит цагийн алдаа машинуудын жагсаалтыг «ачаалж чадсангүй» болгохгүй — зөвхөн төлөвийн мөрөнд.
        return connectRealtime(store, onStatus, toLogin)
          .then((stop) => {
            if (cancelled) stop();
            else disconnect = stop;
          })
          .catch((err: unknown) => {
            console.error('Бодит цагийн холболт амжилтгүй:', err);
            onStatus('error');
          });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof AuthRequiredError) {
          toLogin();
          return;
        }
        if (err instanceof TenantBlockedError) {
          setSummary('');
          setBlocked(err.block);
          return;
        }
        console.error(err);
        setSummary('');
        setError(err instanceof Error ? err.message : 'Машинуудыг ачаалж чадсангүй');
      });
    return () => {
      cancelled = true;
      alive.current = false;
      clearInterval(sweep);
      poll.stop();
      disconnect?.();
      layer.current?.detach();
      layer.current = undefined;
    };
  }, [store]);

  const onReady = useCallback(
    (map: MlMap) => {
      void import('maplibre-gl').then(({ Popup }) => {
        if (!alive.current) return;
        setMap(map);
        const popup = new Popup({ closeButton: false, closeOnClick: false, maxWidth: '280px', offset: 14 });
        layer.current = attachUnitsLayer(
          map,
          store,
          (html, at) => {
            if (html === null) popup.remove();
            else popup.setLngLat(at).setHTML(html).addTo(map);
          },
          select,
          readView(),
          readClustered(),
        );
        layer.current.setVisible(visible.current);
      });
    },
    [store, select],
  );

  // Давхаргыг сонголттой нийцүүлнэ (сервер `type`-аар зурсны дараа хадгалсан `status` уншигдах үед ч).
  useEffect(() => {
    layer.current?.setView(view);
  }, [view]);
  useEffect(() => {
    layer.current?.setClustered(clustered);
  }, [clustered]);
  // Сонгосон машин бүлэгт нуугдахгүй.
  useEffect(() => {
    layer.current?.setPinned(selected);
  }, [selected]);

  // Жагсаалтын шүүлт газрын зурагт ч; давхарга бэлэн болоогүй бол `onReady` авна.
  const onFilter = useCallback((ids: ReadonlySet<string> | null) => {
    visible.current = ids;
    layer.current?.setVisible(ids);
  }, []);
  // Жагсаалтаас сонгоход газрын зураг тэр машин руу очно (зураг дээр дарахад байрнаасаа хөдлөхгүй). Зураг хараахан
  // ачаалагдаагүй бол бэлэн болмогц очно.
  const pendingFocus = useRef<string | null>(null);
  const focusUnit = useCallback(
    (m: MlMap, unitId: string) => {
      const p = store.getState().units.get(unitId)?.position;
      if (!p) return;
      m.easeTo({ center: [p.lon, p.lat], zoom: Math.max(m.getZoom(), 13), duration: 600, offset: mapOffset(m) });
    },
    [store],
  );
  useEffect(() => {
    if (!map || !pendingFocus.current) return;
    focusUnit(map, pendingFocus.current);
    pendingFocus.current = null;
  }, [map, focusUnit]);
  const selectFromList = useCallback(
    (unitId: string) => {
      select(unitId);
      if (comparing.current) return;
      if (window.matchMedia(NARROW).matches) writePref(LIST_KEY, 'off');
      if (map) focusUnit(map, unitId);
      else pendingFocus.current = unitId;
    },
    [map, focusUnit, select],
  );
  // Өөр машин сонгоход шинийг нь дагана; самбар хаахад зогсоно (`close`).
  useEffect(() => {
    if (!map || !selected || !following) return;
    return followUnit(map, store, selected, () => {
      setFollowing(false);
    });
  }, [map, store, selected, following]);
  const close = (): void => {
    setSelected(null);
    setTrackOpen(false);
    setFollowing(false);
  };

  const compare = (on: boolean): void => {
    if (on) close();
    setPicks(on ? [] : null);
  };
  const nameOf = useCallback(
    (unitId: string) => store.getState().info.get(unitId)?.name ?? unitId.slice(0, 8),
    [store],
  );

  if (blocked) return <TenantBlockedNotice block={blocked} />;

  return (
    <div className="monitor">
      {listOpen && !error && (
        <UnitSidebar
          store={store}
          view={view}
          infoFailed={infoFailed}
          selected={selected}
          picks={picks}
          onCompare={compare}
          onSelect={selectFromList}
          onFilter={onFilter}
          onClose={() => {
            writePref(LIST_KEY, 'off');
          }}
        />
      )}
      <div className="monitor__map">
        <MongoliaMap onReady={onReady} />
        {/* Алдааны үед машин байхгүй тул сонголт хэрэггүй — мөн алдааны мэдэгдэлтэй давхцахгүй. */}
        {!error && (
          <div className="map-tools">
            {!listOpen && (
              <div className="nm-segmented">
                <button
                  type="button"
                  onClick={() => {
                    writePref(LIST_KEY, 'on');
                  }}
                >
                  Жагсаалт
                </button>
              </div>
            )}
            <div className="nm-segmented" role="group" aria-label="Машиныг харуулах">
              {(
                [
                  ['type', 'Төрөл'],
                  ['status', 'Төлөв'],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={view === v}
                  onClick={() => {
                    writePref(VIEW_KEY, v);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="nm-segmented">
              <button
                type="button"
                aria-pressed={clustered}
                title="Ойролцоо машинуудыг нэг бөмбөлөг болгож тоог харуулна"
                onClick={() => {
                  writePref(CLUSTER_KEY, clustered ? 'off' : 'on');
                }}
              >
                Бүлэглэх
              </button>
            </div>
            <IfModule module="alerts">
              <GeofenceToggle map={map} kind="geofences" />
            </IfModule>
            <GeofenceToggle map={map} kind="places" />
          </div>
        )}
        {picks && !error && (
          <ComparePanel
            picks={picks}
            nameOf={nameOf}
            map={map}
            onRemove={select}
            onAuthRequired={toLogin}
            onClose={() => {
              compare(false);
            }}
          />
        )}
        {selected && trackOpen && (
          <TrackPanel
            key={`track-${selected}`}
            unitId={selected}
            unitName={store.getState().info.get(selected)?.name ?? null}
            map={map}
            onAuthRequired={toLogin}
            onClose={() => {
              setTrackOpen(false);
            }}
          />
        )}
        {selected && !error && (
          <UnitPanel
            key={selected}
            unitId={selected}
            store={store}
            following={following}
            onFollow={setFollowing}
            trackOpen={trackOpen}
            onTrack={setTrackOpen}
            onClose={close}
            onAuthRequired={toLogin}
          />
        )}
        {error ? (
          <div className="nm-notice nm-notice--danger map-error" role="alert">
            <div>
              <div className="nm-notice__title">Машинуудыг ачаалж чадсангүй</div>
              {error}
            </div>
          </div>
        ) : (
          summary && (
            <p className="nm-panel map-status" role="status">
              {summary}
              {live && (
                <span className="map-status__live">
                  {' · '}
                  {LIVE_LABEL[live]}
                  {polling && POLLING_LABEL}
                </span>
              )}
            </p>
          )
        )}
      </div>
    </div>
  );
}
