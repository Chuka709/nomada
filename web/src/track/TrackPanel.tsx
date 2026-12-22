'use client';
// M01 «Явсан зам»: сонгосон машины хугацааны хүрээ сонгоод замыг газрын зурагт зурна; доод талын тоглуулагч
// (×1 = 1 мин зам / 1 сек, ×64 хүртэл), цагийн шугам, тухайн мөчийн хурд, асаалт. Газрын зураг байхгүй бол
// (ачаалж байгаа) зурахгүй. Тоглуулагчийн байрлал React state-д биш — requestAnimationFrame + ref.
import type { Map as MlMap } from 'maplibre-gl';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { TenantBlockedError } from '@/units/load-states';
import SensorLane from './SensorLane';
import {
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

const SPEEDS = [1, 2, 4, 8, 16, 32, 64] as const;
/** Хурдны графикийн viewBox (SVG нь өргөнөөрөө сунана). */
const CHART_W = 1000;
const CHART_H = 32;
/** ×1 үед 1 секундэд замын 60 секунд. */
const BASE_RATE = 60;

type Load =
  | { kind: 'idle' }
  | { kind: 'loading'; n: number }
  | { kind: 'ready'; track: Track }
  | { kind: 'error'; message: string };

// Хөтчүүд `mn-MN`-ийг бүрэн дэмждэггүй (AM/PM гарна) — гараар: «12/16 13:07».
const pad = (n: number): string => String(n).padStart(2, '0');
const fmtTime = (ms: number): string => {
  const d = new Date(ms);
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const fmtDur = (ms: number): string => {
  const m = Math.round(ms / 60_000);
  return m < 60 ? `${String(m)} мин` : `${String(Math.floor(m / 60))} ц ${String(m % 60)} мин`;
};

export default function TrackPanel({
  unitId,
  unitName,
  map,
  onAuthRequired,
  onClose,
}: {
  unitId: string;
  unitName: string | null;
  map: MlMap | null;
  onAuthRequired: () => void;
  onClose: () => void;
}) {
  const id = useId();
  const [preset, setPreset] = useState<Preset>('today');
  const [load, setLoad] = useState<Load>({ kind: 'idle' });
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(8);
  // Цагийн шугамын байрлал (мс) — слайдер, шошго. Хөдөлгөөний үед секунд тутам биш, frame бүрт шинэчлэгдэнэ.
  const [cursor, setCursor] = useState(0);
  // Тоглуулах давталт сүүлийн утгыг ref-ээс уншина (setState-ийн updater дотор side effect хийхгүй).
  const cursorRef = useRef(0);
  useEffect(() => {
    cursorRef.current = cursor;
  }, [cursor]);
  const layer = useRef<TrackLayer | null>(null);
  const abort = useRef<AbortController | null>(null);

  const track = load.kind === 'ready' ? load.track : null;
  const stats = useMemo(() => (track ? trackStats(track) : null), [track]);
  const stops = useMemo(() => (track ? findStops(track) : []), [track]);
  const chart = useMemo(() => (track ? speedPath(track, CHART_W, CHART_H) : null), [track]);
  const [showStops, setShowStops] = useState(false);
  const start = track && track.length > 0 ? (track.t[0] ?? 0) : 0;
  const end = track && track.length > 0 ? (track.t[track.length - 1] ?? 0) : 0;

  // Зам зурах / арилгах.
  useEffect(() => {
    if (!map || !track) return;
    const l = showTrack(map, track, stops);
    layer.current = l;
    return () => {
      l.remove();
      layer.current = null;
    };
  }, [map, track, stops]);

  // Тоглуулагчийн толгой.
  useEffect(() => {
    if (!track) return;
    layer.current?.setHead(positionAt(track, cursor));
  }, [track, cursor]);

  // Тоглуулах: frame бүрт хугацааг урагшлуулна; төгсгөлд зогсоно.
  useEffect(() => {
    if (!playing || !track) return;
    let raf = 0;
    let last = performance.now();
    const step = (now: number): void => {
      const dt = now - last;
      last = now;
      const next = Math.min(end, cursorRef.current + dt * BASE_RATE * speed);
      cursorRef.current = next;
      setCursor(next);
      if (next >= end) setPlaying(false);
      else raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
    };
  }, [playing, track, speed, end]);

  // Машин солигдох, хаах үед ачаалж буй хүсэлтийг цуцална.
  useEffect(
    () => () => {
      abort.current?.abort();
    },
    [],
  );

  const show = (): void => {
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setPlaying(false);
    setLoad({ kind: 'loading', n: 0 });
    const { from, to } = presetRange(preset, new Date());
    loadTrack(unitId, from, to, {
      signal: ctl.signal,
      onProgress: (n) => {
        if (!ctl.signal.aborted) setLoad({ kind: 'loading', n });
      },
    }).then(
      (tr) => {
        if (ctl.signal.aborted) return;
        setCursor(tr.length > 0 ? (tr.t[0] ?? 0) : 0);
        setLoad({ kind: 'ready', track: tr });
      },
      (err: unknown) => {
        if (ctl.signal.aborted) return;
        if (err instanceof TrackError && err.status === 401) {
          onAuthRequired();
          return;
        }
        setLoad({
          kind: 'error',
          message:
            err instanceof TenantBlockedError
              ? 'Байгууллагын эрх түр хаагдсан'
              : err instanceof Error
                ? err.message
                : 'Ачаалж чадсангүй',
        });
      },
    );
  };

  const head = track ? positionAt(track, cursor) : null;
  const headSpeed = track && head ? track.speed[head.i] : undefined;
  const headIgn = track && head ? track.ign[head.i] : undefined;

  return (
    <section className="nm-panel track" aria-label="Явсан зам">
      <div className="track__bar">
        <span className="track__title" title={unitId}>
          Явсан зам · {unitName ?? unitId.slice(0, 8)}
        </span>
        <label className="nm-sr" htmlFor={`${id}-p`}>
          Хугацаа
        </label>
        <select
          id={`${id}-p`}
          className="nm-select track__period"
          value={preset}
          onChange={(e) => {
            setPreset(e.target.value as Preset);
          }}
        >
          {PRESETS.map((p) => (
            <option key={p.key} value={p.key}>
              {p.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="nm-btn nm-btn--primary nm-btn--sm"
          onClick={show}
          disabled={load.kind === 'loading'}
        >
          {load.kind === 'ready' ? 'Шинэчлэх' : 'Замыг харуулах'}
        </button>
        <span className="track__status" role="status">
          {load.kind === 'loading' && `Ачаалж байна… ${load.n > 0 ? `${load.n.toLocaleString('mn-MN')} цэг` : ''}`}
          {load.kind === 'error' && <span className="nm-field__error">{load.message}</span>}
          {track && track.length === 0 && 'Энэ хугацаанд байршлын мэдээлэл алга'}
          {track && stats && track.length > 0 && (
            <>
              {stats.distanceKm.toLocaleString('mn-MN', { maximumFractionDigits: 1 })} км · {fmtDur(stats.durationMs)}
              {stats.maxSpeed !== null && ` · дээд ${String(Math.round(stats.maxSpeed))} км/ц`} ·{' '}
              {stops.length > 0 && `${String(stops.length)} зогсолт · `}
              {track.length.toLocaleString('mn-MN')} цэг
              {track.truncated && ' (хэт олон цэг — эхний хэсэг)'}
            </>
          )}
        </span>
        <button
          type="button"
          className="nm-btn nm-btn--ghost nm-btn--icon nm-btn--sm"
          onClick={onClose}
          aria-label="Замыг хаах"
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
          <button
            type="button"
            className="nm-btn nm-btn--secondary nm-btn--icon nm-btn--sm"
            aria-label={playing ? 'Түр зогсоох' : 'Тоглуулах'}
            onClick={() => {
              if (!playing && cursor >= end) setCursor(start);
              setPlaying((p) => !p);
            }}
          >
            {playing ? (
              <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
                <rect x="4" y="3" width="3" height="10" rx="1" />
                <rect x="9" y="3" width="3" height="10" rx="1" />
              </svg>
            ) : (
              <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
                <path d="M5 3.5v9l7-4.5z" />
              </svg>
            )}
          </button>
          <label className="nm-sr" htmlFor={`${id}-s`}>
            Тоглуулах хурд
          </label>
          <select
            id={`${id}-s`}
            className="nm-select track__speed"
            value={speed}
            title="×1 — 1 секундэд замын 1 минут"
            onChange={(e) => {
              setSpeed(Number(e.target.value) as (typeof SPEEDS)[number]);
            }}
          >
            {SPEEDS.map((s) => (
              <option key={s} value={s}>
                ×{s}
              </option>
            ))}
          </select>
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
              aria-label="Цагийн шугам"
              aria-valuetext={fmtTime(cursor)}
              onChange={(e) => {
                setCursor(Number(e.target.value));
              }}
            />
          </div>
          <span className="track__now nm-num">
            {fmtTime(cursor)}
            {headSpeed !== undefined && !Number.isNaN(headSpeed) && ` · ${String(Math.round(headSpeed))} км/ц`}
            {headIgn === 1 ? ' · асаалттай' : headIgn === 0 ? ' · унтарсан' : ''}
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
          <p className="track__legend" aria-label="Шугамын өнгө">
            <i className="track__sw track__sw--0" /> &lt; 60 км/ц <i className="track__sw track__sw--1" /> 60–90{' '}
            <i className="track__sw track__sw--2" /> &gt; 90 <i className="track__dot" /> зогсолт ≥ 5 мин
          </p>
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
              Зогсолт ({stops.length})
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
                <span>{fmtDur(s.end - s.start)}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
