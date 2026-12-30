'use client';
// M01: хэд хэдэн машины замыг нэг цагийн шугам дээр зэрэг харах, тоглуулах. Машиныг жагсаалтаас (эсвэл зураг дээр
// дарж) сонгоход зам нь шууд ачаалагдана. Мөр бүр өөрийн замыг ачаална — нэг нь алдвал бусад нь хэвээр.
import { localeTag, t } from '@/i18n/t';
import type { Map as MlMap } from 'maplibre-gl';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TenantBlockedError } from '@/units/load-states';
import { COMPARE_COLORS, headAt, MAX_COMPARE, type Pick, timeSpan } from './compare';
import { attachCompareLayer, type CompareLayer } from './compare-layer';
import { fitTracks } from './fit';
import { fmtTime } from './format';
import { PlayControls, usePlayback } from './playback';
import {
  loadTrack,
  type Preset,
  PRESETS,
  presetRange,
  speedPath,
  type Track,
  TrackError,
  trackStats,
} from './track-api';

const CHART_W = 1000;
const CHART_H = 24;
const colorOf = (p: Pick): string => COMPARE_COLORS[p.slot] ?? COMPARE_COLORS[0];

export default function ComparePanel({
  picks,
  nameOf,
  map,
  onRemove,
  onAuthRequired,
  onClose,
}: {
  picks: readonly Pick[];
  nameOf: (unitId: string) => string;
  map: MlMap | null;
  onRemove: (unitId: string) => void;
  onAuthRequired: () => void;
  onClose: () => void;
}) {
  // Хүрээг нэг удаа тогтооно: дараа нэмсэн машин ч яг ижил хугацаагаар ачаалагдана.
  const [period, setPeriod] = useState<{ preset: Preset; from: Date; to: Date }>(() => ({
    preset: 'today',
    ...presetRange('today', new Date()),
  }));
  const choose = (preset: Preset): void => {
    setPeriod({ preset, ...presetRange(preset, new Date()) });
  };
  const [tracks, setTracks] = useState<ReadonlyMap<string, Track>>(new Map());
  const onTrack = useCallback((unitId: string, tr: Track | null) => {
    setTracks((cur) => {
      const next = new Map(cur);
      if (tr) next.set(unitId, tr);
      else next.delete(unitId);
      return next;
    });
  }, []);

  const span = useMemo(() => timeSpan(tracks.values()), [tracks]);
  const start = span?.start ?? 0;
  const end = span?.end ?? 0;
  const pb = usePlayback(start, end);
  const { cursor } = pb;

  const layer = useRef<CompareLayer | null>(null);
  useEffect(() => {
    if (!map) return;
    const l = attachCompareLayer(map);
    layer.current = l;
    return () => {
      l.remove();
      layer.current = null;
    };
  }, [map]);
  useEffect(() => {
    layer.current?.setLines(
      picks.flatMap((p) => {
        const track = tracks.get(p.id);
        return track ? [{ color: colorOf(p), track }] : [];
      }),
    );
  }, [map, picks, tracks]);
  // Шинэ зам ачаалагдахад бүгдийг багтаана; машин хасахад зургийг хөдөлгөхгүй.
  const shown = useRef(0);
  useEffect(() => {
    if (map && tracks.size > shown.current) fitTracks(map, tracks.values(), 80);
    shown.current = map ? tracks.size : 0;
  }, [map, tracks]);
  useEffect(() => {
    layer.current?.setHeads(
      picks.flatMap((p) => {
        const track = tracks.get(p.id);
        const at = track && headAt(track, cursor);
        return at ? [{ color: colorOf(p), name: nameOf(p.id), lat: at.lat, lon: at.lon }] : [];
      }),
    );
  }, [map, picks, tracks, cursor, nameOf]);

  return (
    <section className="nm-panel track compare" aria-label={t('Зам харьцуулах')}>
      <div className="track__bar">
        <span className="track__title">{t('Зам харьцуулах')}</span>
        <select
          className="nm-select track__period"
          aria-label={t('Хугацаа')}
          value={period.preset}
          onChange={(e) => {
            choose(e.target.value as Preset);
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
          className="nm-btn nm-btn--secondary nm-btn--sm"
          disabled={picks.length === 0}
          onClick={() => {
            choose(period.preset);
          }}
        >
          {t('Шинэчлэх')}
        </button>
        <span className="track__status">
          {picks.length === 0
            ? t('Жагсаалтаас {0} хүртэл машин сонгоно уу', String(MAX_COMPARE))
            : t('{0}/{1} машин', String(picks.length), String(MAX_COMPARE))}
        </span>
        <button
          type="button"
          className="nm-btn nm-btn--ghost nm-btn--icon nm-btn--sm"
          onClick={onClose}
          aria-label={t('Харьцуулалтыг хаах')}
        >
          <Cross />
        </button>
      </div>
      {span && (
        <div className="compare__row">
          <span className="compare__controls">
            <PlayControls pb={pb} start={start} end={end} />
          </span>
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
              pb.setCursor(Number(e.target.value));
            }}
          />
          <span className="track__now nm-num">{fmtTime(cursor)}</span>
        </div>
      )}
      {picks.length > 0 && (
        <ul className="compare__list">
          {picks.map((p) => (
            <Row
              key={`${p.id}:${String(period.from.getTime())}:${String(period.to.getTime())}`}
              unitId={p.id}
              name={nameOf(p.id)}
              color={colorOf(p)}
              from={period.from}
              to={period.to}
              start={start}
              end={end}
              cursor={cursor}
              onTrack={onTrack}
              onRemove={onRemove}
              onAuthRequired={onAuthRequired}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function Row({
  unitId,
  name,
  color,
  from,
  to,
  start,
  end,
  cursor,
  onTrack,
  onRemove,
  onAuthRequired,
}: {
  unitId: string;
  name: string;
  color: string;
  from: Date;
  to: Date;
  start: number;
  end: number;
  cursor: number;
  onTrack: (unitId: string, tr: Track | null) => void;
  onRemove: (unitId: string) => void;
  onAuthRequired: () => void;
}) {
  const [track, setTrack] = useState<Track | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [count, setCount] = useState(0);
  const auth = useRef(onAuthRequired);
  useEffect(() => {
    auth.current = onAuthRequired;
  }, [onAuthRequired]);

  // Мөр устах (машин хасах, хугацаа солих) үед хүсэлт цуцлагдаж, зам арилна.
  useEffect(() => {
    const ctl = new AbortController();
    loadTrack(unitId, from, to, {
      signal: ctl.signal,
      onProgress: (n) => {
        if (!ctl.signal.aborted) setCount(n);
      },
    }).then(
      (tr) => {
        if (ctl.signal.aborted) return;
        setTrack(tr);
        onTrack(unitId, tr);
      },
      (err: unknown) => {
        if (ctl.signal.aborted) return;
        if (err instanceof TrackError && err.status === 401) {
          auth.current();
          return;
        }
        setError(
          err instanceof TenantBlockedError
            ? t('Байгууллагын эрх түр хаагдсан')
            : err instanceof Error
              ? err.message
              : t('Ачаалж чадсангүй'),
        );
      },
    );
    return () => {
      ctl.abort();
      onTrack(unitId, null);
    };
  }, [unitId, from, to, onTrack]);

  const stats = useMemo(() => (track ? trackStats(track) : null), [track]);
  const path = useMemo(
    () => (track ? speedPath(track, CHART_W, CHART_H, 400, { start, end }).d : ''),
    [track, start, end],
  );
  const speed = track ? (headAt(track, cursor)?.speed ?? null) : null;
  const x = end > start ? ((cursor - start) / (end - start)) * CHART_W : 0;

  return (
    <li className="compare__row">
      <span className="compare__name" title={name}>
        <i className="compare__swatch" style={{ background: color }} />
        <span>{name}</span>
      </span>
      {track && track.length > 0 ? (
        <svg
          className="track__chart"
          viewBox={`0 0 ${String(CHART_W)} ${String(CHART_H)}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path d={path} style={{ fill: color, stroke: color }} className="compare__speed" />
          <path d={`M${x.toFixed(1)} 0V${String(CHART_H)}`} className="compare__cursor" />
        </svg>
      ) : (
        <span className="track__status" role="status">
          {error ? (
            <span className="nm-field__error">{error}</span>
          ) : track ? (
            t('Энэ хугацаанд байршлын мэдээлэл алга')
          ) : (
            t('Ачаалж байна… {0}', count > 0 ? t('{0} цэг', count.toLocaleString(localeTag())) : '')
          )}
        </span>
      )}
      <span className="compare__stats nm-num">
        {stats && track && track.length > 0 && (
          <>
            <b>{t('{0} км/ц', speed === null ? '—' : String(Math.round(speed)))}</b>
            <small title={track.truncated ? t('Хэт олон цэг — зөвхөн эхний хэсэг') : undefined}>
              {t(
                '{0} км{1}{2}',
                stats.distanceKm.toLocaleString(localeTag(), { maximumFractionDigits: 1 }),
                stats.maxSpeed !== null && t(' · дээд {0}', String(Math.round(stats.maxSpeed))),
                track.truncated && t(' · дутуу'),
              )}
            </small>
          </>
        )}
      </span>
      <button
        type="button"
        className="nm-btn nm-btn--ghost nm-btn--icon nm-btn--sm"
        aria-label={t('{0}: хасах', name)}
        onClick={() => {
          onRemove(unitId);
        }}
      >
        <Cross />
      </button>
    </li>
  );
}

function Cross() {
  return (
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
  );
}
