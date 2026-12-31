'use client';
// «Энд хэн байсан бэ» (M01): газрын зураг дээр дарж цэг, хугацаа сонгоход тэнд байсан машинууд цагтайгаа гарна.
import { t } from '@/i18n/t';
import type { Map as MlMap } from 'maplibre-gl';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePointAddress } from '@/addresses/PointAddress';
import { GeofencesError } from '@/geofences/geofence-api';
import { parseRange, toLocalInput } from '@/messages/messages-api';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { toLogin } from '@/shell/to-login';
import { fmtDur } from '@/track/format';
import { TrackPanel } from '@/track/lazy-panels';
import { type Preset, presetRange, PRESETS } from '@/track/track-api';
import { dateTime, userZone } from '@/ui/zone';
import { loadUnitRows } from '@/units/unit-info';
import { UnitRecord } from '@/units/units-list';
import { ListState } from '@/users/ListState';
import { type Answer, byUnit, findPresence, type Question, RADII, type Visit } from './presence-api';
import { attachPresenceLayer, showArea } from './presence-layer';

const MongoliaMap = dynamic(() => import('@/map/MongoliaMap'), { ssr: false });

interface Point {
  lat: number;
  lon: number;
}
type Period = Preset | 'custom';
const shortTime = (iso: string): string => dateTime(Date.parse(iso), userZone()).slice(5, 16);

export default function PresenceView() {
  const { block, handle } = useSettingsErrors();
  const [point, setPoint] = useState<Point | null>(null);
  const [radius, setRadius] = useState<number>(100);
  const [period, setPeriod] = useState<Period>('day');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ question: Question; answer: Answer } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const [units, setUnits] = useState<ReadonlyMap<string, UnitRecord>>(new Map());
  const [map, setMap] = useState<MlMap | null>(null);
  const [track, setTrack] = useState<{ unitId: string; at: number } | null>(null);
  const draw = useRef<ReturnType<typeof attachPresenceLayer> | null>(null);
  // Зам нээлттэй үед зураг дээрх даралт нь замынх: асуултыг санамсаргүй солихгүй.
  const trackOpen = useRef(false);
  const address = usePointAddress(point);

  useEffect(() => {
    let cancelled = false;
    loadUnitRows('name,plate_number,type,icon,color', UnitRecord).then(
      (rows) => {
        if (!cancelled) setUnits(new Map(rows.map((r) => [r.id, r])));
      },
      // Нэр нь гарахгүй ч хариу хэвээр.
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const custom = period === 'custom' ? parseRange(from, to) : null;
  const rangeError = typeof custom === 'string' ? custom : null;

  useEffect(() => {
    if (!point || rangeError !== null) return;
    const range = period === 'custom' ? parseRange(from, to) : presetRange(period, new Date());
    if (typeof range === 'string') return;
    const question: Question = { ...point, radius, ...range };
    let cancelled = false;
    // Огноо бичиж байхад завсрын утга бүрийг асуухгүй.
    const timer = setTimeout(() => {
      setBusy(true);
      findPresence(question).then(
        (answer) => {
          if (cancelled) return;
          setResult({ question, answer });
          setFailed(null);
          setBusy(false);
        },
        (err: unknown) => {
          if (cancelled) return;
          setResult(null);
          setFailed({ text: handle(err), forbidden: err instanceof GeofencesError && err.status === 403 });
          setBusy(false);
        },
      );
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      setBusy(false);
    };
  }, [point, radius, period, from, to, rangeError, attempt, handle]);

  const onReady = useCallback((m: MlMap) => {
    draw.current = attachPresenceLayer(m);
    m.on('click', (e) => {
      if (trackOpen.current) return;
      const at = e.lngLat.wrap();
      setResult(null);
      setPoint({ lat: at.lat, lon: at.lng });
    });
    setMap(m);
  }, []);
  useEffect(() => {
    if (!map || !point) return;
    draw.current?.([point.lon, point.lat], radius);
    if (!trackOpen.current) showArea(map, [point.lon, point.lat], radius, true);
  }, [map, point, radius]);
  useEffect(() => {
    const closed = trackOpen.current && track === null;
    trackOpen.current = track !== null;
    if (!map) return;
    map.getCanvas().style.cursor = track ? '' : 'crosshair';
    // Утсанд зам нээлттэй үед зураг бүтэн дэлгэцтэй: шинэ хэмжээгээр нь буцаана.
    map.resize();
    if (closed && point) showArea(map, [point.lon, point.lat], radius);
  }, [map, track, point, radius]);

  const choose = (next: Period): void => {
    if (next === 'custom') {
      const r = period === 'custom' ? null : presetRange(period, new Date());
      if (r) {
        setFrom(toLocalInput(r.from));
        setTo(toLocalInput(r.to));
      }
    }
    setPeriod(next);
  };
  // Хугацаа буруу бол хуучин хариуг шинэ хугацаанынх мэт үзүүлэхгүй.
  const shown = rangeError === null ? result : null;
  const groups = shown ? byUnit(shown.answer.data) : [];
  const nameOf = (id: string): string => units.get(id)?.name ?? id.slice(0, 8);

  return (
    <div className={`geo who-page${track ? ' is-track' : ''}`}>
      <aside className="geo__side cov who" aria-label={t('Энд хэн байсан бэ')} aria-busy={busy}>
        <header className="geo__head">
          <h1>
            <span className="nm-crumbs" aria-label={t('Зам#хуудас')}>
              <Link href="/map">{t('Газрын зураг')}</Link>
              <span aria-hidden="true">/</span>
            </span>{' '}
            {t('Энд хэн байсан бэ')}
          </h1>
        </header>
        <div className="cov__filters">
          <div className="who__row">
            <select
              className="nm-select"
              aria-label={t('Хугацаа')}
              value={period}
              onChange={(e) => {
                choose(e.target.value as Period);
              }}
            >
              {PRESETS.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.label}
                </option>
              ))}
              <option value="custom">{t('Хугацаа сонгох…')}</option>
            </select>
            <select
              className="nm-select"
              aria-label={t('Хүрээ')}
              value={radius}
              onChange={(e) => {
                setRadius(Number(e.target.value));
              }}
            >
              {RADII.map((r) => (
                <option key={r} value={r}>
                  {r < 1000 ? t('{0} м дотор', String(r)) : t('{0} км дотор', String(r / 1000))}
                </option>
              ))}
            </select>
          </div>
          {period === 'custom' && (
            <>
              <div className="who__row who__row--time">
                <input
                  type="datetime-local"
                  className="nm-input"
                  aria-label={t('Эхлэх#цаг')}
                  aria-invalid={rangeError !== null}
                  value={from}
                  onChange={(e) => {
                    setFrom(e.target.value);
                  }}
                />
                <input
                  type="datetime-local"
                  className="nm-input"
                  aria-label={t('Дуусах#цаг')}
                  aria-invalid={rangeError !== null}
                  value={to}
                  onChange={(e) => {
                    setTo(e.target.value);
                  }}
                />
              </div>
              {rangeError !== null && (
                <p className="nm-field__error who__error" role="alert">
                  {rangeError}
                </p>
              )}
            </>
          )}
        </div>
        <div className="cov__body">
          {!point && !block && (
            <div className="nm-empty">
              <p className="nm-strong">{t('Газрын зураг дээр дарж цэгээ сонгоно уу')}</p>
              <p className="nm-muted">{t('Тэнд зогссон, хажуугаар нь өнгөрсөн машинууд цагтайгаа гарна.')}</p>
            </div>
          )}
          {point && (
            <>
              <p className="who__place">{address ?? `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}`}</p>
              <ListState
                block={block}
                loading={busy && !result}
                failed={failed}
                forbidden={t('Түүхийг байршил харах эрхтэй хүн харна')}
                retry={() => {
                  setFailed(null);
                  setAttempt((n) => n + 1);
                }}
              />
            </>
          )}
          {point && !block && shown && (
            <div role="status">
              {groups.length === 0 ? (
                <div className="nm-empty">
                  <p className="nm-strong">{t('Энэ хугацаанд энд машин байгаагүй')}</p>
                  <p className="nm-muted">{t('Хүрээгээ томруулах эсвэл хугацаагаа өөрчилж үзнэ үү.')}</p>
                </div>
              ) : (
                <p className="nm-muted who__sum">
                  {shown.answer.truncated
                    ? t('Эхний {0} удаагийнх. Хугацаагаа богиносгож бүрэн харна уу.', String(shown.answer.data.length))
                    : t('{0} машин, {1} удаа', String(groups.length), String(shown.answer.data.length))}
                </p>
              )}
            </div>
          )}
          {point && !block && shown && groups.length > 0 && (
            <ul className="who__list">
              {groups.map(([id, visits]) => (
                <li key={id}>
                  <strong>
                    <Link href={`/units/${id}`}>{nameOf(id)}</Link>
                  </strong>
                  {visits.map((v) => {
                    const at = Date.parse(v.arrived_at ?? v.last_seen_at);
                    return (
                      <button
                        key={v.last_seen_at}
                        type="button"
                        title={t('Энэ өдрийн зам')}
                        aria-pressed={track?.unitId === id && track.at === at}
                        onClick={() => {
                          setTrack({ unitId: id, at });
                        }}
                      >
                        <span className="nm-num">{when(v)}</span>
                        <small className="nm-muted">{how(v, shown.question.from.getTime())}</small>
                      </button>
                    );
                  })}
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>
      <div className="geo__map">
        <MongoliaMap onReady={onReady} show3DButton={false} />
        {track && (
          <TrackPanel
            key={`${track.unitId}-${String(track.at)}`}
            unitId={track.unitId}
            unitName={units.get(track.unitId)?.name ?? null}
            map={map}
            startAt={track.at}
            lastFix={() => null}
            onShown={() => undefined}
            onAuthRequired={toLogin}
            onClose={() => {
              setTrack(null);
            }}
          />
        )}
      </div>
    </div>
  );
}

function when(v: Visit): string {
  const last = shortTime(v.last_seen_at);
  if (v.arrived_at === null) return `… – ${last}`;
  const first = shortTime(v.arrived_at);
  if (first === last) return first;
  return `${first} – ${first.slice(0, 5) === last.slice(0, 5) ? last.slice(6) : last}`;
}
function how(v: Visit, from: number): string {
  if (v.passing) return t('өнгөрсөн');
  const last = Date.parse(v.last_seen_at);
  if (v.arrived_at === null) return last < from ? t('зогссон, шинэ мэдээ ирээгүй') : t('өмнө нь ирсэн');
  const ms = last - Date.parse(v.arrived_at);
  return ms < 60_000 ? t('1 минут хүрэхгүй') : fmtDur(ms);
}
