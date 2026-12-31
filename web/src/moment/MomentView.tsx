'use client';
// «Цаг ухраах» (M01): гулсуураар сонгосон агшинд бүх машин хаана байсныг бодит цагийн зурагтай ижил дүрсээр харуулна.
import { localeTag, t } from '@/i18n/t';
import type { Map as MlMap } from 'maplibre-gl';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePointAddress } from '@/addresses/PointAddress';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { toLogin } from '@/shell/to-login';
import { TrackPanel } from '@/track/lazy-panels';
import { UNIT_STATUS_LABEL } from '@/ui/unit-visuals';
import { speedText } from '@/ui/units';
import { addDays, dateTime, userZone } from '@/ui/zone';
import { focusUnit } from '@/units/follow';
import { loadAllUnits, type UnitInfo } from '@/units/unit-info';
import { lastSeenMs, type UnitState } from '@/units/unit-state';
import { attachUnitsLayer, type UnitsLayer } from '@/units/units-layer';
import { createUnitsStore } from '@/units/units-store';
import {
  countMoment,
  dayAt,
  floorStep,
  loadMoment,
  momentLink,
  momentStatus,
  type MomentStatus,
  sameTimeOn,
  startAt,
  STEP_MIN,
  STEP_MS,
} from './moment';

const MongoliaMap = dynamic(() => import('@/map/MongoliaMap'), { ssr: false });
/** Гулсуурыг чирж байхад завсрын агшин бүрийг асуухгүй. */
const SETTLE_MS = 250;
/** Үзсэн агшнууд: буцаж чирэхэд дахин татахгүй. */
const KEEP = 60;
/** Үүнээс саяхны агшныг хадгалахгүй: цэгүүд нь ирсээр байж болно. */
const FRESH_MS = 60 * 60_000;
/** Доод самбарт халхлагдаагүй хэсгийн голд; утсанд самбар зургийн бараг тэн хагасыг эзэлнэ. */
const above = (m: Pick<MlMap, 'getContainer'>): [number, number] => [
  0,
  -Math.round(m.getContainer().clientHeight * (window.innerWidth <= 640 ? 0.25 : 0.12)),
];
const NO_INFO: ReadonlyMap<string, UnitInfo> = new Map();
const SHOWN: readonly MomentStatus[] = ['moving', 'idle', 'stopped', 'no_gps', 'offline', 'none'];
const LABEL: Record<MomentStatus, string> = { ...UNIT_STATUS_LABEL, none: t('Мэдээлэлгүй') };
const HOURS = [0, 6, 12, 18, 24] as const;

const hhmm = (ms: number, tz: string): string => dateTime(ms, tz).slice(11, 16);

export default function MomentView({ initial }: { initial: number | null }) {
  const { block, handle } = useSettingsErrors();
  const tz = userZone();
  const [now, setNow] = useState(() => Date.now());
  const [at, setAt] = useState(() =>
    initial === null ? startAt(Date.now()) : Math.min(initial, floorStep(Date.now())),
  );
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ at: number; states: UnitState[] } | null>(null);
  const [failed, setFailed] = useState<{ at: number; text: string } | null>(null);
  const [info, setInfo] = useState(NO_INFO);
  const [selected, setSelected] = useState<string | null>(null);
  const [trackOpen, setTrackOpen] = useState(false);
  const [map, setMap] = useState<MlMap | null>(null);
  const [store] = useState(createUnitsStore);
  const layer = useRef<UnitsLayer | null>(null);
  const cache = useRef(new Map<number, UnitState[]>());
  const framed = useRef(false);

  useEffect(() => {
    let cancelled = false;
    loadAllUnits().then(
      (list) => {
        if (cancelled) return;
        store.getState().setInfo(list);
        setInfo(store.getState().info);
      },
      // Нэр, дүрс дутуу ч машинууд зурагт харагдана.
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [store]);

  useEffect(() => {
    let cancelled = false;
    const show = (states: UnitState[]): void => {
      store.getState().replaceAll(states);
      setLoaded({ at, states });
      setFailed(null);
    };
    const timer = setTimeout(
      () => {
        window.history.replaceState(null, '', momentLink(at));
        const known = cache.current.get(at);
        if (known) {
          show(known);
          return;
        }
        loadMoment(at, () => !cancelled).then(
          (states) => {
            if (cancelled) return;
            if (Date.now() - at > FRESH_MS) cache.current.set(at, states);
            const [oldest] = cache.current.keys();
            if (cache.current.size > KEEP && oldest !== undefined) cache.current.delete(oldest);
            show(states);
          },
          (err: unknown) => {
            if (cancelled) return;
            // Өөр агшны машинууд энэ цагийн доор үлдэж төөрөгдүүлэхгүй.
            store.getState().replaceAll([]);
            setLoaded(null);
            setFailed({ at, text: handle(err) });
          },
        );
      },
      cache.current.has(at) ? 0 : SETTLE_MS,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [at, attempt, store, handle]);

  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      layer.current?.detach();
      layer.current = null;
    };
  }, []);
  const onReady = useCallback(
    (m: MlMap) => {
      void import('maplibre-gl').then(({ Popup }) => {
        if (!alive.current) return;
        const popup = new Popup({ closeButton: false, closeOnClick: false, maxWidth: '280px', offset: 14 });
        layer.current = attachUnitsLayer(
          m,
          store,
          (html, point) => {
            if (html === null) popup.remove();
            else popup.setLngLat(point).setHTML(html).addTo(m);
          },
          setSelected,
          'status',
        );
        setMap(m);
      });
    },
    [store, setSelected],
  );
  useEffect(() => {
    layer.current?.setPinned(selected);
  }, [selected, map]);

  // Зөвхөн эхний удаа бүх машинаа багтаана: дараа нь цаг солиход хэрэглэгчийн харж буй газар хөдлөхгүй.
  useEffect(() => {
    if (!map || !loaded || framed.current) return;
    const points = loaded.states.flatMap((s) => (s.position ? [s.position] : []));
    if (points.length === 0) return;
    framed.current = true;
    const lons = points.map((p) => p.lon);
    const lats = points.map((p) => p.lat);
    map.fitBounds(
      [
        [Math.min(...lons), Math.min(...lats)],
        [Math.max(...lons), Math.max(...lats)],
      ],
      {
        padding: { top: 48, left: 48, right: 64, bottom: Math.min(240, map.getContainer().clientHeight / 3) },
        maxZoom: 13,
        duration: 0,
      },
    );
  }, [map, loaded]);

  const go = (ms: number): void => {
    const current = Date.now();
    setNow(current);
    setAt(Math.min(ms, floorStep(current)));
  };
  const day = dayAt(at, tz);
  const today = dateTime(now, tz).slice(0, 10);
  const goDay = (date: string): void => {
    const ms = sameTimeOn(date, at, Date.now(), tz);
    if (ms !== null) go(ms);
  };

  const problem = failed?.at === at ? failed.text : null;
  const busy = loaded?.at !== at && problem === null;
  const counts = loaded && countMoment(loaded.states, info);
  const total = counts ? SHOWN.reduce((n, s) => n + counts[s], 0) : 0;
  const names = new Intl.Collator(localeTag(), { numeric: true });
  const units = [...info.values()].filter((u) => u.active !== false).sort((a, b) => names.compare(a.name, b.name));
  const state = loaded?.states.find((s) => s.unit_id === selected);
  const nameOf = (id: string): string => info.get(id)?.name ?? id.slice(0, 8);

  if (block) return <TenantBlockedNotice block={block} />;
  return (
    <div className="monitor">
      <div className="monitor__map">
        <MongoliaMap onReady={onReady} show3DButton={false} />
        {selected && trackOpen ? (
          <TrackPanel
            key={selected}
            unitId={selected}
            unitName={info.get(selected)?.name ?? null}
            map={map}
            startAt={at}
            lastFix={() => null}
            onShown={() => undefined}
            onAuthRequired={toLogin}
            onClose={() => {
              setTrackOpen(false);
            }}
          />
        ) : (
          <section className="nm-panel moment" aria-label={t('Цаг ухраах')} aria-busy={busy}>
            {selected && (
              <Card
                name={nameOf(selected)}
                plate={info.get(selected)?.plate_number ?? null}
                state={state}
                tz={tz}
                onTrack={() => {
                  setTrackOpen(true);
                }}
                onClose={() => {
                  setSelected(null);
                }}
              />
            )}
            <div className="moment__bar">
              <h1>{t('Цаг ухраах')}</h1>
              <div className="moment__day">
                <button
                  type="button"
                  className="nm-btn nm-btn--ghost nm-btn--icon"
                  aria-label={t('Өмнөх өдөр')}
                  onClick={() => {
                    goDay(addDays(day.date, -1));
                  }}
                >
                  <span aria-hidden="true">‹</span>
                </button>
                <input
                  type="date"
                  className="nm-input"
                  aria-label={t('Огноо')}
                  value={day.date}
                  max={today}
                  onChange={(e) => {
                    goDay(e.target.value);
                  }}
                />
                <button
                  type="button"
                  className="nm-btn nm-btn--ghost nm-btn--icon"
                  aria-label={t('Дараагийн өдөр')}
                  disabled={day.date >= today}
                  onClick={() => {
                    goDay(addDays(day.date, 1));
                  }}
                >
                  <span aria-hidden="true">›</span>
                </button>
              </div>
              <select
                className="nm-select moment__find"
                aria-label={t('Машин олох')}
                value={selected ?? ''}
                onChange={(e) => {
                  const id = e.target.value;
                  setSelected(id || null);
                  if (id && map) focusUnit(map, store, id, above)();
                }}
              >
                <option value="">{t('Машин олох')}</option>
                {units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
              <Link className="nm-btn nm-btn--secondary moment__now" href="/map">
                {t('Одоо руу буцах')}
              </Link>
            </div>
            <div className="moment__slide">
              <button
                type="button"
                className="nm-btn nm-btn--secondary nm-btn--icon"
                aria-label={t('{0} минут ухраах', String(STEP_MIN))}
                onClick={() => {
                  go(at - STEP_MS);
                }}
              >
                <span aria-hidden="true">−</span>
              </button>
              <output className="moment__time nm-num">{hhmm(at, tz)}</output>
              <button
                type="button"
                className="nm-btn nm-btn--secondary nm-btn--icon"
                aria-label={t('{0} минут урагшлуулах', String(STEP_MIN))}
                disabled={at + STEP_MS > floorStep(now)}
                onClick={() => {
                  go(at + STEP_MS);
                }}
              >
                <span aria-hidden="true">+</span>
              </button>
              <div className="moment__track">
                <input
                  type="range"
                  aria-label={t('Цаг')}
                  aria-valuetext={hhmm(at, tz)}
                  min={0}
                  max={day.hours * 60 - STEP_MIN}
                  step={STEP_MIN}
                  value={(at - day.from) / 60_000}
                  onChange={(e) => {
                    go(day.from + Number(e.target.value) * 60_000);
                  }}
                />
                <div className="moment__hours nm-num" aria-hidden="true">
                  {HOURS.map((h) => (
                    <span key={h}>{h}</span>
                  ))}
                </div>
              </div>
            </div>
            <div className="moment__sum" role="status">
              {problem !== null ? (
                <>
                  <span className="nm-field__error">{problem}</span>
                  <button
                    type="button"
                    className="nm-btn nm-btn--secondary nm-btn--sm"
                    onClick={() => {
                      setFailed(null);
                      setAttempt((n) => n + 1);
                    }}
                  >
                    {t('Дахин оролдох')}
                  </button>
                </>
              ) : busy || !counts ? (
                <span className="nm-muted">{t('Ачаалж байна…')}</span>
              ) : total === counts.none ? (
                <span>{t('Энэ агшинд болон өмнөх 7 хоногт нь мэдээлэл ирээгүй. Өөр өдөр сонгоно уу.')}</span>
              ) : (
                SHOWN.filter((s) => counts[s] > 0).map((s) => (
                  <span key={s} className="moment__count">
                    <i data-status={s} aria-hidden="true" />
                    {LABEL[s]} <b className="nm-num">{counts[s].toLocaleString(localeTag())}</b>
                  </span>
                ))
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

function Card({
  name,
  plate,
  state,
  tz,
  onTrack,
  onClose,
}: {
  name: string;
  plate: string | null;
  state: UnitState | undefined;
  tz: string;
  onTrack: () => void;
  onClose: () => void;
}) {
  const address = usePointAddress(state?.position ?? null);
  const status = momentStatus(state);
  const seen = state ? lastSeenMs(state) : null;
  const speed = state?.position?.speed_kmh;
  return (
    <div className="moment__card">
      <div className="moment__who">
        <strong>{name}</strong>
        {plate && plate !== name && <span className="nm-muted nm-num">{plate}</span>}
        <span className="moment__count">
          <i data-status={status} aria-hidden="true" />
          {LABEL[status]}
          {status === 'moving' && speed != null && <b className="nm-num">{speedText(speed)}</b>}
        </span>
      </div>
      <p className="nm-muted">
        {address && <>{address} · </>}
        {seen !== null && t('Сүүлийн мэдээ {0}', dateTime(seen, tz).slice(0, 16))}
        {seen === null && state && t('Энэ агшнаас өмнөх 7 хоногт мэдээлэл ирээгүй')}
      </p>
      <div className="moment__acts">
        <button type="button" className="nm-btn nm-btn--primary nm-btn--sm" onClick={onTrack}>
          {t('Энэ өдрийн зам')}
        </button>
        <button type="button" className="nm-btn nm-btn--ghost nm-btn--sm" onClick={onClose}>
          {t('Хаах')}
        </button>
      </div>
    </div>
  );
}
