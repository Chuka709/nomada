'use client';

// Хуваалцсан холбоос (`/share#<token>`): зочин нэвтрэхгүйгээр машины байршлыг харна. 15 секунд тутам шинэчилнэ.
import { t } from '@/i18n/t';
import type { Map as MlMap, Marker } from 'maplibre-gl';
import dynamic from 'next/dynamic';
import { useEffect, useRef, useState } from 'react';
import { Logo } from '@/shell/Logo';
import { browserZone } from '@/ui/zone';
import { whenText } from '@/ui/when';
import { etaText, isStale, openLink, phaseText, type SharedLocation, tokenOf } from './share-api';

const MongoliaMap = dynamic(() => import('@/map/MongoliaMap'), { ssr: false });
const POLL_MS = 15_000;

type State = { is: 'loading' | 'gone' | 'offline' } | { is: 'ready'; data: SharedLocation; at: number; lost: boolean };

export default function SharedView() {
  const [state, setState] = useState<State>({ is: 'loading' });
  useEffect(() => {
    let live = true;
    let busy = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const token = tokenOf(window.location.hash);
    const poll = async (): Promise<void> => {
      if (busy) return;
      clearTimeout(timer);
      busy = true;
      try {
        const data = token === null ? null : await openLink(token);
        if (!live) return;
        setState(data ? { is: 'ready', data, at: Date.now(), lost: false } : { is: 'gone' });
        if (!data) return;
      } catch {
        if (!live) return;
        // Сүлжээ түр тасрахад сүүлчийн байршил хэвээр үлдэнэ.
        setState((s) => (s.is === 'ready' ? { ...s, at: Date.now(), lost: true } : { is: 'offline' }));
      } finally {
        busy = false;
      }
      // Далд цонх асуухгүй: буцаж нээхэд шууд шинэчилнэ.
      if (!document.hidden) timer = setTimeout(() => void poll(), POLL_MS);
    };
    const wake = () => {
      if (document.hidden) clearTimeout(timer);
      else void poll();
    };
    // Нээлттэй цонхонд өөр холбоос буулгавал `#` л солигдож, хуудас дахин ачаалагдахгүй.
    const reload = () => {
      window.location.reload();
    };
    void poll();
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('hashchange', reload);
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('hashchange', reload);
    };
  }, []);

  if (state.is !== 'ready') {
    return (
      <main className="blocked de-link">
        <Logo />
        <div className="blocked__card" role="status">
          {state.is === 'loading' && <p>{t('Байршлыг ачаалж байна…')}</p>}
          {state.is === 'gone' && (
            <>
              <h1>{t('Холбоос хүчингүй болсон')}</h1>
              <p>{t('Хугацаа нь дууссан эсвэл цуцлагдсан. Холбоос илгээсэн хүнээсээ шинийг аваарай.')}</p>
            </>
          )}
          {state.is === 'offline' && (
            <>
              <h1>{t('Холбогдож чадсангүй')}</h1>
              <p>{t('Сүлжээгээ шалгаарай. Холбогдмогц өөрөө нээгдэнэ.')}</p>
            </>
          )}
        </div>
      </main>
    );
  }

  const { data: s, at, lost } = state;
  const tz = browserZone();
  const now = new Date(at);
  const eta = etaText(s, now, tz);
  const mapped = s.position !== null || s.destination !== null;
  return (
    <main className={mapped ? 'shr' : 'shr is-plain'}>
      {mapped && <SharedMap s={s} />}
      <section className="shr__card">
        <p className="shr__org">{s.organization}</p>
        <h1>{s.title}</h1>
        <p className="shr__phase" role="status">
          {phaseText(s, at)}
        </p>
        {eta && <p className="shr__eta">{eta}</p>}
        {s.phase === 'waiting' && <p className="nm-muted">{t('Замд гармагц байршил нь энд харагдана.')}</p>}
        {s.position && <p className="nm-muted">{t('Байршил ирсэн: {0}', whenText(s.position.at, now, tz))}</p>}
        {isStale(s, at) && (
          <p className="shr__note">{t('Машинаас шинэ мэдээлэл ирээгүй байна. Сүлжээгүй газар явж байж магадгүй.')}</p>
        )}
        {lost && (
          <p className="shr__note" role="alert">
            {t('Шинэчилж чадсангүй. Удахгүй өөрөө дахин оролдоно.')}
          </p>
        )}
        <footer>
          <Logo />
          <span className="nm-muted">{t('Холбоос дуусах: {0}', whenText(s.expires_at, now, tz))}</span>
        </footer>
      </section>
    </main>
  );
}

function mark(className: string): HTMLElement {
  const el = document.createElement('div');
  el.className = className;
  // Хэлбэр нь дотор элементэд: гаднахын `transform`-ыг maplibre байрлалд ашигладаг.
  el.append(document.createElement('span'));
  return el;
}

function SharedMap({ s }: { s: SharedLocation }) {
  const [map, setMap] = useState<MlMap | null>(null);
  const [follow, setFollow] = useState(true);
  const car = useRef<Marker | null>(null);
  const goal = useRef<Marker | null>(null);
  const framed = useRef(false);
  const [pos, dest] = [s.position, s.destination];

  useEffect(() => {
    if (!map) return;
    const free = () => {
      setFollow(false);
    };
    map.on('dragstart', free);
    return () => {
      map.off('dragstart', free);
    };
  }, [map]);

  const [lat, lon, course] = [pos?.lat, pos?.lon, pos?.course_deg ?? null];
  const [dLat, dLon] = [dest?.lat, dest?.lon];
  const arrow = s.moving && course !== null;
  useEffect(() => {
    if (!map) return;
    const life = { gone: false };
    void import('maplibre-gl').then(({ LngLatBounds, Marker: M }) => {
      if (life.gone) return;
      const put = (ref: typeof car, name: string, at: [number, number] | null, anchor: 'center' | 'bottom') => {
        if (!at) {
          ref.current?.remove();
          ref.current = null;
        } else ref.current = (ref.current ?? new M({ element: mark(name), anchor })).setLngLat(at).addTo(map);
      };
      const here: [number, number] | null = lat === undefined || lon === undefined ? null : [lon, lat];
      const there: [number, number] | null = dLat === undefined || dLon === undefined ? null : [dLon, dLat];
      put(goal, 'ord-pin', there, 'bottom');
      put(car, 'shr-car', here, 'center');
      const el = car.current?.getElement();
      el?.classList.toggle('is-moving', arrow);
      const shape = el?.firstElementChild;
      if (shape instanceof HTMLElement) shape.style.transform = arrow ? `rotate(${String(course)}deg)` : '';

      if (!framed.current && (here ?? there)) {
        framed.current = true;
        const box = new LngLatBounds();
        for (const p of [here, there]) if (p) box.extend(p);
        // Өргөн дэлгэцэд карт зургийн зүүн талыг халхална.
        const left = window.innerWidth > 800 ? 420 : 56;
        map.fitBounds(box, { padding: { top: 72, right: 56, bottom: 56, left }, maxZoom: 14, duration: 0 });
      } else if (follow && here && !map.getBounds().contains(here)) map.easeTo({ center: here });
    });
    return () => {
      life.gone = true;
    };
  }, [map, lat, lon, dLat, dLon, course, arrow, follow]);

  return (
    <div className="shr__map" role="group" aria-label={t('Газрын зураг')}>
      <MongoliaMap
        center={lat !== undefined && lon !== undefined ? [lon, lat] : [dLon ?? 104.5, dLat ?? 46.8]}
        zoom={13}
        show3DButton={false}
        onReady={setMap}
      />
      {!follow && lat !== undefined && lon !== undefined && (
        <button
          type="button"
          className="nm-btn nm-btn--secondary nm-btn--sm shr__find"
          onClick={() => {
            setFollow(true);
            map?.easeTo({ center: [lon, lat] });
          }}
        >
          {t('Машин руу очих')}
        </button>
      )}
    </div>
  );
}
