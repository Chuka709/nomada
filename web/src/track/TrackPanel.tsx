'use client';
// M01 «Явсан зам»: сонгосон машины хугацааны хүрээ сонгоод замыг газрын зурагт зурна; доод талын тоглуулагч
// (×1 = 1 мин зам / 1 сек, ×64 хүртэл), цагийн шугам, тухайн мөчийн хурд, асаалт. Газрын зураг байхгүй бол
// (ачаалж байгаа) зурахгүй. Тоглуулагчийн байрлал React state-д биш — requestAnimationFrame + ref.
import { localeTag, t } from '@/i18n/t';
import type { Map as MlMap } from 'maplibre-gl';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { addressKey, addressText } from '@/addresses/addresses-api';
import { useAddresses } from '@/addresses/use-addresses';
import { TenantBlockedError } from '@/units/load-states';
import { distance, distanceText, speedText, speedUnit } from '@/ui/units';
import { dateTime, userZone } from '@/ui/zone';
import { drivingMs, fmtDur, fmtTime } from './format';
import { loadMatched, type MatchedTrack } from './matched-api';
import { PlayControls, usePlayback } from './playback';
import SensorLane from './SensorLane';
import {
  dayOf,
  DEFAULT_STOP,
  findStops,
  loadTrack,
  positionAt,
  type Preset,
  PRESETS,
  presetRange,
  speedPath,
  type Track,
  TrackError,
  trackStats,
} from './track-api';
import { showTrack, type TrackLayer } from './track-layer';

/** Хурдны графикийн viewBox (SVG нь өргөнөөрөө сунана). */
const CHART_W = 1000;
const CHART_H = 32;
/** Сонголтын жагсаалтад нэмэгдэх, бэлэн сонголт биш өдөр. */
const DAY = 'date';
/** Шугамын өнгөний зааг, км/ц (track-layer). */
const BANDS = [60, 90] as const;
const band = (i: 0 | 1): number => Math.round(distance(BANDS[i]));

/** Харуулах хугацаа: бэлэн сонголт, эсвэл `day` агуулсан өдөр. */
interface Query {
  preset: Preset;
  day: number | null;
  /** Ачаалсны дараа зам дээр тааруулна. */
  match: boolean;
}

type Load = { kind: 'loading'; n: number } | { kind: 'ready'; track: Track } | { kind: 'error'; message: string };

type Match =
  | { kind: 'off' }
  | { kind: 'loading'; part: number }
  | { kind: 'ready'; result: MatchedTrack }
  | { kind: 'error'; message: string };

const messageOf = (err: unknown): string =>
  err instanceof TenantBlockedError
    ? t('Байгууллагын эрх түр хаагдсан')
    : err instanceof Error
      ? err.message
      : t('Ачаалж чадсангүй');

export default function TrackPanel({
  unitId,
  unitName,
  map,
  startAt,
  lastFix,
  onShown,
  onAuthRequired,
  onClose,
}: {
  unitId: string;
  unitName: string | null;
  map: MlMap | null;
  /** Өнөөдрийн оронд энэ агшны өдрийг харуулж, тоглуулагчийг энэ агшнаас эхлүүлнэ (мс). */
  startAt?: number;
  /** Байршилтай сүүлийн бичлэгийн цаг (мс); мэдэгдэхгүй бол null. */
  lastFix: () => number | null;
  /** Зам зурагдаж, газрын зураг замын хүрээ рүү очсон. */
  onShown: () => void;
  onAuthRequired: () => void;
  onClose: () => void;
}) {
  const id = useId();
  const [query, setQuery] = useState<Query>({ preset: 'today', day: startAt ?? null, match: false });
  const [load, setLoad] = useState<Load>({ kind: 'loading', n: 0 });
  const layer = useRef<TrackLayer | null>(null);
  const [match, setMatch] = useState<Match>({ kind: 'off' });
  const matchAbort = useRef<AbortController | null>(null);

  const track = load.kind === 'ready' ? load.track : null;
  const stats = useMemo(() => (track ? trackStats(track) : null), [track]);
  const stops = useMemo(() => (track ? findStops(track) : []), [track]);
  const chart = useMemo(() => (track ? speedPath(track, CHART_W, CHART_H) : null), [track]);
  const [showStops, setShowStops] = useState(false);
  const places = useAddresses(showStops ? stops : []);
  const start = track && track.length > 0 ? (track.t[0] ?? 0) : 0;
  const end = track && track.length > 0 ? (track.t[track.length - 1] ?? 0) : 0;
  const pb = usePlayback(start, end);
  const { cursor, setCursor, setPlaying } = pb;

  // Зам зурах / арилгах.
  useEffect(() => {
    if (!map || !track) return;
    const l = showTrack(map, track, stops);
    layer.current = l;
    if (track.length > 0) onShown();
    return () => {
      l.remove();
      layer.current = null;
    };
  }, [map, track, stops, onShown]);

  // Зам дээр тааруулсан зураас; унтраахад GPS-ийн зам буцна.
  const matched = match.kind === 'ready' ? match.result : null;
  useEffect(() => {
    if (!map || !track) return;
    layer.current?.setLine(matched?.track ?? track, matched?.offRoad);
  }, [map, track, stops, matched]);

  // Тоглуулагчийн толгой харагдаж буй зураасаар явна.
  useEffect(() => {
    if (!track) return;
    layer.current?.setHead(positionAt(matched?.track ?? track, cursor));
  }, [track, matched, cursor]);

  // Хаах үед тааруулж буй хүсэлтийг цуцална.
  useEffect(
    () => () => {
      matchAbort.current?.abort();
    },
    [],
  );

  const stopMatch = (): void => {
    matchAbort.current?.abort();
    setMatch({ kind: 'off' });
  };
  const startMatch = useCallback(
    (gps: Track): void => {
      matchAbort.current?.abort();
      const ctl = new AbortController();
      matchAbort.current = ctl;
      setMatch({ kind: 'loading', part: 0 });
      loadMatched(unitId, gps, {
        signal: ctl.signal,
        onProgress: (part) => {
          if (!ctl.signal.aborted) setMatch({ kind: 'loading', part });
        },
      }).then(
        (result) => {
          if (!ctl.signal.aborted) setMatch({ kind: 'ready', result });
        },
        (err: unknown) => {
          if (ctl.signal.aborted) return;
          if (err instanceof TrackError && err.status === 401) {
            onAuthRequired();
            return;
          }
          setMatch({ kind: 'error', message: messageOf(err) });
        },
      );
    },
    [unitId, onAuthRequired],
  );

  // Самбар нээгдэх, хугацаа солигдох бүрд замыг ачаална; өмнөх хүсэлт цуцлагдана.
  useEffect(() => {
    const ctl = new AbortController();
    const now = new Date();
    const { from, to } = query.day === null ? presetRange(query.preset, now) : dayOf(query.day, now);
    loadTrack(unitId, from, to, {
      signal: ctl.signal,
      onProgress: (n) => {
        if (!ctl.signal.aborted) setLoad({ kind: 'loading', n });
      },
    }).then(
      (tr) => {
        if (ctl.signal.aborted) return;
        const first = tr.t[0] ?? 0;
        const wanted = startAt !== undefined && query.day === startAt ? startAt : first;
        setCursor(tr.length > 0 ? Math.min(Math.max(wanted, first), tr.t[tr.length - 1] ?? first) : 0);
        setLoad({ kind: 'ready', track: tr });
        if (query.match && tr.length > 1) startMatch(tr);
      },
      (err: unknown) => {
        if (ctl.signal.aborted) return;
        if (err instanceof TrackError && err.status === 401) {
          onAuthRequired();
          return;
        }
        setLoad({ kind: 'error', message: messageOf(err) });
      },
    );
    return () => {
      ctl.abort();
    };
  }, [unitId, query, startAt, setCursor, startMatch, onAuthRequired]);

  const show = (next: Pick<Query, 'preset' | 'day'>): void => {
    // Тааруулах горим асаалттай байсан бол шинэ замд үргэлжилнэ.
    const wantMatch = match.kind !== 'off';
    stopMatch();
    setPlaying(false);
    setLoad({ kind: 'loading', n: 0 });
    setQuery({ preset: next.preset, day: next.day, match: wantMatch });
  };

  // Сонгосон хугацаа хоосон бол байршилтай сүүлийн өдрийг санал болгоно (холболтгүй машин).
  const last = track && track.length === 0 && query.day === null ? lastFix() : null;

  const head = track ? positionAt(track, cursor) : null;
  const headSpeed = track && head ? track.speed[head.i] : undefined;
  const headIgn = track && head ? track.ign[head.i] : undefined;

  return (
    <section className="nm-panel track" aria-label={t('Явсан зам')}>
      <div className="track__bar">
        <span className="track__title" title={unitId}>
          {t('Явсан зам · {0}', unitName ?? unitId.slice(0, 8))}
        </span>
        <label className="nm-sr" htmlFor={`${id}-p`}>
          {t('Хугацаа')}
        </label>
        <select
          id={`${id}-p`}
          className="nm-select track__period"
          value={query.day === null ? query.preset : DAY}
          onChange={(e) => {
            show({ preset: e.target.value as Preset, day: null });
          }}
        >
          {query.day !== null && <option value={DAY}>{dateTime(query.day, userZone()).slice(0, 10)}</option>}
          {PRESETS.map((p) => (
            <option key={p.key} value={p.key}>
              {p.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="nm-btn nm-btn--secondary nm-btn--sm track__reload"
          onClick={() => {
            show(query);
          }}
          disabled={load.kind === 'loading'}
        >
          {t('Шинэчлэх')}
        </button>
        <span className="track__status" role="status">
          {load.kind === 'loading' &&
            t('Ачаалж байна… {0}', load.n > 0 ? t('{0} цэг', load.n.toLocaleString(localeTag())) : '')}
          {load.kind === 'error' && <span className="nm-field__error">{load.message}</span>}
          {track && track.length === 0 && (
            <>
              {t('Энэ хугацаанд байршлын мэдээлэл алга')}{' '}
              {last !== null && (
                <button
                  type="button"
                  className="nm-btn nm-btn--secondary nm-btn--sm"
                  onClick={() => {
                    show({ preset: query.preset, day: last });
                  }}
                >
                  {t('Сүүлийн мэдээлэлтэй өдөр: {0}', dateTime(last, userZone()).slice(0, 10))}
                </button>
              )}
            </>
          )}
          {track && stats && track.length > 0 && (
            <>
              {t(
                '{0} · {1}{2} · {3}{4} цэг{5}',
                distanceText(stats.distanceKm),
                t('явсан {0}', fmtDur(drivingMs(stats, stops))),
                stats.maxSpeed !== null && t(' · дээд {0}', speedText(stats.maxSpeed)),
                stops.length > 0 && t('{0} зогсолт · ', String(stops.length)),
                track.length.toLocaleString(localeTag()),
                track.truncated && t(' (хэт олон цэг — эхний хэсэг)'),
              )}
            </>
          )}
        </span>
        <button
          type="button"
          className="nm-btn nm-btn--ghost nm-btn--icon nm-btn--sm"
          onClick={onClose}
          aria-label={t('Замыг хаах')}
        >
          <svg
            viewBox="0 0 16 16"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden="true"
          >
            <path d="m4 4 8 8M12 4l-8 8" strokeLinecap="round" />
          </svg>
        </button>
      </div>

      {track && track.length > 1 && (
        <div className="track__player">
          <PlayControls pb={pb} start={start} end={end} />
          <div className="track__timeline">
            {chart && chart.d && (
              <svg
                className="track__chart"
                viewBox={`0 0 ${String(CHART_W)} ${String(CHART_H)}`}
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                {stops.map((s) => (
                  <rect
                    key={s.start}
                    className="track__chart-stop"
                    x={((s.start - start) / Math.max(1, end - start)) * CHART_W}
                    width={Math.max(2, ((s.end - s.start) / Math.max(1, end - start)) * CHART_W)}
                    y={0}
                    height={CHART_H}
                  />
                ))}
                <path className="track__chart-speed" d={chart.d} />
              </svg>
            )}
            <input
              type="range"
              className="track__range"
              min={start}
              max={end}
              step={1000}
              value={cursor}
              aria-label={t('Цагийн шугам')}
              aria-valuetext={fmtTime(cursor)}
              onChange={(e) => {
                setCursor(Number(e.target.value));
              }}
            />
          </div>
          <span className="track__now nm-num">
            {fmtTime(cursor)}
            {headSpeed !== undefined && !Number.isNaN(headSpeed) && ` · ${speedText(headSpeed)}`}
            {headIgn === 1 ? t(' · асаалттай') : headIgn === 0 ? t(' · унтарсан') : ''}
          </span>
          <SensorLane
            key={`${unitId}:${String(start)}:${String(end)}`}
            unitId={unitId}
            start={start}
            end={end}
            cursor={cursor}
            onAuthRequired={onAuthRequired}
          />
        </div>
      )}
      {track && track.length > 1 && (
        <div className="track__foot">
          <p className="track__legend" aria-label={t('Шугамын өнгө')}>
            <span>
              <i className="track__sw track__sw--0" /> &lt; {band(0)} {speedUnit()}
            </span>
            <span>
              <i className="track__sw track__sw--1" /> {band(0)}–{band(1)}
            </span>
            <span>
              <i className="track__sw track__sw--2" /> &gt; {band(1)}
            </span>
            <span>
              <i className="track__dot" /> {t('зогсолт ≥ {0} мин', (track.stopRule ?? DEFAULT_STOP).minMinutes)}
            </span>
            {matched?.offRoad.includes(1) && (
              <span>
                <i className="track__dash" /> {t('зам таараагүй (GPS)')}
              </span>
            )}
          </p>
          <span className="track__match">
            <label>
              <input
                type="checkbox"
                className="nm-check"
                checked={match.kind !== 'off'}
                onChange={(e) => {
                  if (e.target.checked) startMatch(track);
                  else stopMatch();
                }}
              />
              {t('Зам дээр тааруулах')}
            </label>
            <span role="status">
              {match.kind === 'loading' && `${String(Math.floor(match.part * 100))}%`}
              {match.kind === 'error' && <span className="nm-field__error">{match.message}</span>}
            </span>
          </span>
          {stops.length > 0 && (
            <button
              type="button"
              className="nm-btn nm-btn--ghost nm-btn--sm"
              aria-expanded={showStops}
              aria-controls={`${id}-stops`}
              onClick={() => {
                setShowStops((v) => !v);
              }}
            >
              {t('Зогсолт ({0})', stops.length)}
            </button>
          )}
        </div>
      )}
      {showStops && stops.length > 0 && (
        <ol className="track__stops" id={`${id}-stops`}>
          {stops.map((s) => (
            <li key={s.start}>
              <button
                type="button"
                onClick={() => {
                  setPlaying(false);
                  setCursor(s.start);
                  map?.flyTo({ center: [s.lon, s.lat], zoom: Math.max(map.getZoom(), 14), duration: 600 });
                }}
              >
                <span className="nm-num">
                  {fmtTime(s.start)}–
                  {fmtTime(s.end).slice(0, 5) === fmtTime(s.start).slice(0, 5)
                    ? fmtTime(s.end).slice(6)
                    : fmtTime(s.end)}
                </span>
                <span className="track__place">{addressText(places.get(addressKey(s)))}</span>
                <span>{fmtDur(s.end - s.start)}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
