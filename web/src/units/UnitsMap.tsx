'use client';
// Суурь газрын зураг + машины давхарга. Эхний төлөвийг `/api/v1/states`-оос татаж store-д хийнэ; газрын
// зураг store-ийг шууд сонсоно. Дараа нь Centrifugo-гоор шинэчлэлийг багцалж store руу; бодит цаг байхгүй үед
// 10 сек тутмын polling (docs/12). React state-д зөвхөн тоо, холболтын төлөв ба алдааны мессеж.
import type { Map as MlMap } from 'maplibre-gl';
import { useCallback, useEffect, useRef, useState } from 'react';
import CommandPanel from '@/commands/CommandPanel';
import MongoliaMap from '@/map/MongoliaMap';
import { connectRealtime, type RealtimeStatus } from '@/realtime/connect';
import { createPollFallback } from '@/realtime/poll-fallback';
import { AuthRequiredError, loadAllStates, type TenantBlock, TenantBlockedError } from './load-states';
import { attachUnitsLayer } from './units-layer';
import { createUnitsStore } from './units-store';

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
  const detach = useRef<(() => void) | undefined>(undefined);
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
      detach.current?.();
      detach.current = undefined;
    };
  }, [store]);

  const onReady = useCallback(
    (map: MlMap) => {
      void import('maplibre-gl').then(({ Popup }) => {
        if (!alive.current) return;
        const popup = new Popup({ closeButton: true, maxWidth: '280px' });
        detach.current = attachUnitsLayer(
          map,
          store,
          (html, at) => {
            popup.setLngLat(at).setHTML(html).addTo(map);
          },
          setSelected,
        );
      });
    },
    [store],
  );

  if (blocked) return <TenantBlockedNotice block={blocked} />;

  return (
    <>
      <MongoliaMap onReady={onReady} />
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
      {(summary || error) && (
        <p
          role={error ? 'alert' : 'status'}
          style={{
            position: 'absolute',
            top: 52,
            left: 10,
            margin: 0,
            padding: '6px 10px',
            borderRadius: 6,
            font: '13px system-ui, sans-serif',
            background: error ? '#fff3f3' : 'rgba(255,255,255,0.92)',
            color: error ? '#9b1c1c' : 'inherit',
            boxShadow: '0 1px 4px rgba(0,0,0,0.2)',
          }}
        >
          {error ?? summary}
          {!error && live && (
            <span>
              {' · '}
              {LIVE_LABEL[live]}
              {polling && POLLING_LABEL}
            </span>
          )}
        </p>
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
    <div
      role="alert"
      style={{
        position: 'absolute',
        inset: 0,
        display: 'grid',
        placeItems: 'center',
        background: '#f6f7f9',
        font: '15px system-ui, sans-serif',
      }}
    >
      <div
        style={{
          maxWidth: 460,
          padding: '24px 28px',
          background: '#fff',
          borderRadius: 8,
          boxShadow: '0 1px 6px rgba(0,0,0,0.15)',
        }}
      >
        <h1 style={{ margin: '0 0 12px', fontSize: 20 }}>{t.title}</h1>
        <p style={{ margin: 0, lineHeight: 1.5 }}>{t.body}</p>
      </div>
    </div>
  );
}
