'use client';
// Суурь газрын зураг + машины давхарга. Эхний төлөвийг `/api/v1/states`-оос татаж store-д хийнэ; газрын
// зураг store-ийг шууд сонсоно. Дараа нь Centrifugo-гоор шинэчлэлийг багцалж store руу; бодит цаг байхгүй үед
// 10 сек тутмын polling (docs/12). React state-д зөвхөн тоо, холболтын төлөв ба алдааны мессеж.
import type { Map as MlMap } from 'maplibre-gl';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import CommandPanel from '@/commands/CommandPanel';
import MongoliaMap from '@/map/MongoliaMap';
import { connectRealtime, type RealtimeStatus } from '@/realtime/connect';
import { createPollFallback } from '@/realtime/poll-fallback';
import { AuthRequiredError, loadAllStates, type TenantBlock, TenantBlockedError } from './load-states';
import { loadAllUnits } from './unit-info';
import { attachUnitsLayer, type UnitsLayer, type UnitsView } from './units-layer';
import { createUnitsStore } from './units-store';

// Газрын зургийн сонголтууд хөтөчид (localStorage). Сервер дээр үргэлж анхдагч утга — hydration-ийн дараа
// хадгалсныг уншина.
const VIEW_KEY = 'nomada.map.view';
const CLUSTER_KEY = 'nomada.map.cluster';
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

function toLogin(): void {
  // /auth/login нь Keycloak руу 302 хийдэг route handler — client navigation биш, бүтэн шилжилт хэрэгтэй.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.assign(`/auth/login?to=${encodeURIComponent(window.location.pathname)}`);
}

export default function UnitsMap() {
  const [store] = useState(createUnitsStore);
  const layer = useRef<UnitsLayer | undefined>(undefined);
  // «Төрөл» (өнгөт icon) эсвэл «Төлөв» — хэрэглэгчийн сонголт хөтөчид хадгалагдана.
  const view = useSyncExternalStore(subscribePrefs, readView, () => 'type' as const);
  const clustered = useSyncExternalStore(subscribePrefs, readClustered, () => true);
  const [summary, setSummary] = useState<string>('Машинуудыг ачаалж байна…');
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<TenantBlock | null>(null);
  const [live, setLive] = useState<RealtimeStatus | null>(null);
  const [polling, setPolling] = useState(false);
  // Командын цонхонд сонгосон машин (зөвхөн ID — байршил React state-д биш).
  const [selected, setSelected] = useState<string | null>(null);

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
    loadAllUnits()
      .then((list) => {
        if (!cancelled) store.getState().setInfo(list);
      })
      .catch((err: unknown) => {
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
        const placed = states.filter((s) => s.position).length;
        setSummary(`${String(states.length)} машин, ${String(placed)} нь газрын зураг дээр`);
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
        const popup = new Popup({ closeButton: true, maxWidth: '280px' });
        layer.current = attachUnitsLayer(
          map,
          store,
          (html, at) => {
            popup.setLngLat(at).setHTML(html).addTo(map);
          },
          setSelected,
          readView(),
          readClustered(),
        );
      });
    },
    [store],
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

  if (blocked) return <TenantBlockedNotice block={blocked} />;

  return (
    <>
      <MongoliaMap onReady={onReady} />
      {/* Алдааны үед машин байхгүй тул сонголт хэрэггүй — мөн алдааны мэдэгдэлтэй давхцахгүй. */}
      {!error && (
        <div className="map-tools">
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
        </div>
      )}
      {selected && (
        <CommandPanel
          key={selected}
          unitId={selected}
          onClose={() => {
            setSelected(null);
          }}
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
    </>
  );
}

const BLOCK_TEXT: Record<TenantBlock, { title: string; body: string }> = {
  soft_blocked: {
    title: 'Төлбөрийн хугацаа хэтэрсэн',
    body:
      'Үйлчилгээ түр хязгаарлагдлаа. Таны төхөөрөмжүүдийн өгөгдөл хадгалагдсаар байгаа тул төлбөр төлөгдсөний ' +
      'дараа бүх түүх харагдана. Нэхэмжлэлийн талаар Nomada-гийн санхүүгийн хэлтэст хандана уу.',
  },
  suspended: {
    title: 'Байгууллагын эрх түдгэлзсэн',
    body: 'Танай байгууллагын Nomada-д нэвтрэх эрх түр түдгэлзсэн байна. Nomada-гийн дэмжлэгт хандана уу.',
  },
};

/** Харилцагч блоклогдсон үед газрын зургийн оронд (docs/07 төлбөрийн урсгал, API 402/403). */
function TenantBlockedNotice({ block }: { block: TenantBlock }) {
  const t = BLOCK_TEXT[block];
  return (
    <div role="alert" className="blocked">
      <div className="blocked__card">
        <h1>{t.title}</h1>
        <p>{t.body}</p>
      </div>
    </div>
  );
}
