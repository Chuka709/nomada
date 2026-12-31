'use client';
// Суурь газрын зураг + машины давхарга. Төлөвийг `useLiveUnits` store-д хийнэ; газрын зураг store-ийг шууд сонсоно.
import { t } from '@/i18n/t';
import type { Map as MlMap } from 'maplibre-gl';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { GeofenceToggle } from '@/geofences/GeofenceToggle';
import MongoliaMap from '@/map/MongoliaMap';
import { IfModule } from '@/shell/ModuleGate';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { toLogin } from '@/shell/to-login';
import { type Pick, togglePick } from '@/track/compare';
import { ComparePanel, TrackPanel, UnitPanel } from '@/track/lazy-panels';
import { focusUnit, followUnit, mapOffset } from './follow';
import UnitSidebar from './UnitSidebar';
import { lastFixMs } from './unit-state';
import { Sheet } from '@/ui/Sheet';
import { attachUnitsLayer, type UnitsLayer, type UnitsView } from './units-layer';
import { createUnitsStore } from './units-store';
import { useLiveUnits } from './use-live-units';

// Зөвхөн шинэ байгууллагад харагдана: бусдад хуудасны хэмжээг ихэсгэхгүй.
const StartCard = dynamic(() => import('@/help/StartCard').then((m) => m.StartCard), { ssr: false });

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

export default function UnitsMap({
  user,
  initialUnit = null,
  initialTrack = false,
}: {
  user: string;
  initialUnit?: string | null;
  initialTrack?: boolean;
}) {
  const [store] = useState(createUnitsStore);
  const { summary, live, error, blocked, infoFailed } = useLiveUnits(store);
  const layer = useRef<UnitsLayer | undefined>(undefined);
  // «Төрөл» (өнгөт icon) эсвэл «Төлөв» — хэрэглэгчийн сонголт хөтөчид хадгалагдана.
  const view = useSyncExternalStore(subscribePrefs, readView, () => 'type' as const);
  const clustered = useSyncExternalStore(subscribePrefs, readClustered, () => true);
  const listOpen = useSyncExternalStore(subscribePrefs, readListOpen, () => false);
  const visible = useRef<ReadonlySet<string> | null>(null);
  // Сонгосон машин (зөвхөн ID — байршлыг самбар өөрөө store-оос уншина).
  const [selected, setSelected] = useState<string | null>(initialUnit);
  /** Газрын зураг очих ёстой машин. */
  const [target, setTarget] = useState(() => (initialUnit === null ? null : { id: initialUnit, track: initialTrack }));
  // «Явсан зам» холбоосоор ирсэн бол тоглуулагч шууд нээлттэй.
  const [trackOpen, setTrackOpen] = useState(initialTrack);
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
    else {
      setSelected(unitId);
      setTarget(null);
    }
  }, []);
  // Трекийн давхаргад газрын зураг хэрэгтэй (onReady-ээс).
  const [map, setMap] = useState<MlMap | null>(null);

  // Компонент амьд эсэх: map-ийн `onReady` → async import дуусахаас өмнө unmount болбол (map устсан) давхарга нэмэхгүй.
  const alive = useRef(false);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      layer.current?.detach();
      layer.current = undefined;
    };
  }, []);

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
  // Жагсаалтаас, эсвэл холбоосоор сонгоход газрын зураг тэр машин руу очно (зураг дээр дарахад байрнаасаа хөдлөхгүй).
  // Зураг, байршил хараахан ачаалагдаагүй бол бэлэн болмогц; зам түрүүлж зурагдвал замын хүрээ үлдэнэ.
  const stopFocus = useRef<(() => void) | undefined>(undefined);
  const framed = useRef(false);
  useEffect(() => {
    if (!map || !target || framed.current) return;
    const stop = focusUnit(map, store, target.id, (m) => mapOffset(m, target.track));
    stopFocus.current = stop;
    return stop;
  }, [map, store, target]);
  const onTrackShown = useCallback(() => {
    framed.current = true;
    stopFocus.current?.();
  }, []);
  const selectFromList = useCallback(
    (unitId: string) => {
      select(unitId);
      if (comparing.current) return;
      if (window.matchMedia(NARROW).matches) writePref(LIST_KEY, 'off');
      framed.current = false;
      setTarget({ id: unitId, track: trackOpen });
    },
    [select, trackOpen],
  );
  // Өөр машин сонгоход шинийг нь дагана; самбар хаахад зогсоно (`close`).
  useEffect(() => {
    if (!map || !selected || !following) return;
    return followUnit(
      map,
      store,
      selected,
      () => {
        setFollowing(false);
      },
      (m) => mapOffset(m, trackOpen),
    );
  }, [map, store, selected, following, trackOpen]);
  const close = (): void => {
    setSelected(null);
    setTarget(null);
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
          top={<StartCard user={user} />}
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
                  {t('Жагсаалт')}
                </button>
              </div>
            )}
            <Sheet label={t('Давхарга')}>
              <div className="nm-segmented" role="group" aria-label={t('Машиныг харуулах')}>
                {(
                  [
                    ['type', t('Төрөл')],
                    ['status', t('Төлөв')],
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
                  title={t('Ойролцоо машинуудыг нэг бөмбөлөг болгож тоог харуулна')}
                  onClick={() => {
                    writePref(CLUSTER_KEY, clustered ? 'off' : 'on');
                  }}
                >
                  {t('Бүлэглэх')}
                </button>
              </div>
              <IfModule module="alerts">
                <GeofenceToggle map={map} kind="geofences" />
              </IfModule>
              <GeofenceToggle map={map} kind="places" />
              <Link className="nm-btn nm-btn--secondary map-tools__link" href="/map/multi">
                {t('Зэрэг харах')}
              </Link>
              <Link className="nm-btn nm-btn--secondary map-tools__link" href="/map/moment">
                {t('Цаг ухраах')}
              </Link>
              <Link className="nm-btn nm-btn--secondary map-tools__link" href="/map/who">
                {t('Энд хэн байсан бэ')}
              </Link>
            </Sheet>
          </div>
        )}
        {!listOpen && !selected && !error && (
          <div className="nm-panel start-float">
            <StartCard user={user} />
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
            lastFix={() => {
              const s = store.getState().units.get(selected);
              return s ? lastFixMs(s) : null;
            }}
            onShown={onTrackShown}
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
              <div className="nm-notice__title">{t('Машинуудыг ачаалж чадсангүй')}</div>
              {error}
            </div>
          </div>
        ) : (
          summary && (
            <p className="nm-panel map-status" role="status">
              {summary}
              {live && <span className="map-status__live"> · {live}</span>}
            </p>
          )
        )}
      </div>
    </div>
  );
}
