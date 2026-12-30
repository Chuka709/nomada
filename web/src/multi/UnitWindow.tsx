'use client';
// Нэг машины цонх: өөрийн газрын зураг, машинаа дагана, ард нь сүүлийн 30 минутын ул мөр, доор нь хаяг.
import { t } from '@/i18n/t';
import type { Map as MlMap } from 'maplibre-gl';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { usePointAddress } from '@/addresses/PointAddress';
import MongoliaMap from '@/map/MongoliaMap';
import { toLogin } from '@/shell/to-login';
import { loadTrack, TrackError } from '@/track/track-api';
import { UnitBadge } from '@/ui/UnitBadge';
import { UNIT_STATUS_LABEL } from '@/ui/unit-visuals';
import { followUnit } from '@/units/follow';
import { iconOf } from '@/units/unit-info';
import { lastSeenMs, statusOf } from '@/units/unit-state';
import { attachUnitsLayer, type UnitsLayer } from '@/units/units-layer';
import { formatAge } from '@/units/units-list';
import type { UnitsStore } from '@/units/units-store';
import { distance, speedUnit } from '@/ui/units';
import { Trail, TRAIL_MS } from './multi';
import { attachTrail } from './trail-layer';

const ZOOM = 14;
const CENTER = (): [number, number] => [0, 0];

export function UnitWindow({
  unitId,
  store,
  now,
  onRemove,
}: {
  unitId: string;
  /** Зөвхөн сонгосон машинууд (`mirrorPicked`). */
  store: UnitsStore;
  now: number;
  onRemove: (unitId: string) => void;
}) {
  const info = useStore(store, (s) => s.info.get(unitId));
  const state = useStore(store, (s) => s.units.get(unitId));
  const pos = state?.position ?? null;
  const [map, setMap] = useState<MlMap | null>(null);
  const [following, setFollowing] = useState(true);
  const [trail] = useState(() => new Trail());
  const redraw = useRef<(() => void) | null>(null);
  const layer = useRef<UnitsLayer | null>(null);
  const address = usePointAddress(pos);

  const onReady = useCallback(
    (m: MlMap) => {
      layer.current = attachUnitsLayer(m, store, () => undefined, undefined, 'type', false);
      layer.current.setPinned(unitId);
      redraw.current = attachTrail(m, trail);
      setMap(m);
    },
    [store, unitId, trail],
  );
  useEffect(
    () => () => {
      layer.current?.detach();
      layer.current = null;
      redraw.current = null;
    },
    [],
  );
  useEffect(() => {
    if (!map || !following) return;
    return followUnit(
      map,
      store,
      unitId,
      () => {
        setFollowing(false);
      },
      CENTER,
    );
  }, [map, store, unitId, following]);

  // Ул мөр: анхны байршил мэдэгдмэгц түүх, дараа нь ирсэн цэг бүр.
  const at = state?.device_time ? Date.parse(state.device_time) : null;
  const lon = pos?.lon;
  const lat = pos?.lat;
  useEffect(() => {
    if (at === null || lon === undefined || lat === undefined) return;
    trail.add(at, lon, lat);
    redraw.current?.();
  }, [trail, at, lon, lat]);
  const first = useRef<number | null>(null);
  const known = at !== null && pos !== null;
  useEffect(() => {
    first.current ??= at;
  }, [at]);
  useEffect(() => {
    if (!known || first.current === null) return;
    const abort = new AbortController();
    const to = first.current;
    loadTrack(unitId, new Date(to - TRAIL_MS), new Date(to + 1), { signal: abort.signal }).then(
      (tr) => {
        if (abort.signal.aborted) return;
        trail.load(tr);
        redraw.current?.();
      },
      (err: unknown) => {
        if (abort.signal.aborted) return;
        if (err instanceof TrackError && err.status === 401) toLogin();
        // Ул мөр л дутуу: шинэ цэгүүдээс үргэлжлэн зурагдана.
        else console.warn('Машины ул мөр ачаалагдсангүй:', err);
      },
    );
    return () => {
      abort.abort();
    };
  }, [known, unitId, trail]);

  const name = info?.name ?? unitId.slice(0, 8);
  const status = !state || state.connection.status === 'never_connected' ? 'never' : statusOf(state);
  const online = status === 'moving' || status === 'stopped';
  const seen = state ? lastSeenMs(state) : null;

  return (
    <article className="mv-win" aria-label={name}>
      <header className="mv-win__head">
        <UnitBadge icon={iconOf(info)} color={info?.color} status={status} course={pos?.course_deg ?? 0} size="sm" />
        <h2 className="mv-win__name">
          {name}
          {info?.plate_number && info.plate_number !== name && <small className="nm-num">{info.plate_number}</small>}
        </h2>
        {online && (
          <span className="mv-win__speed">
            <b className="nm-num">{Math.round(distance(pos?.speed_kmh ?? 0))}</b> {speedUnit()}
          </span>
        )}
        <Link
          href={`/map?unit=${encodeURIComponent(unitId)}`}
          className="nm-btn nm-btn--ghost nm-btn--icon nm-btn--sm"
          aria-label={t('{0}: дэлгэрэнгүй', name)}
          title={t('Дэлгэрэнгүй')}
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
            <path
              d="M9.5 3H13v3.5M13 3 8.5 7.5M6.5 13H3V9.5M3 13l4.5-4.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </Link>
        <button
          type="button"
          className="nm-btn nm-btn--ghost nm-btn--icon nm-btn--sm"
          aria-label={t('{0}: цонхыг хаах', name)}
          title={t('Хаах')}
          onClick={() => {
            onRemove(unitId);
          }}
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
      </header>
      <div className="mv-win__map">
        {pos ? (
          <MongoliaMap compact center={[pos.lon, pos.lat]} zoom={ZOOM} onReady={onReady} />
        ) : (
          <p className="mv-win__none">
            {status !== 'never' ? t('GPS байршил тогтоогоогүй байна.') : t('Энэ машинаас мэдээлэл ирээгүй байна.')}
          </p>
        )}
        {map && !following && (
          <button
            type="button"
            className="nm-btn nm-btn--secondary nm-btn--sm mv-win__follow"
            onClick={() => {
              setFollowing(true);
            }}
          >
            {t('Буцааж дагах')}
          </button>
        )}
      </div>
      {pos && (
        <footer className="mv-win__foot">
          <span className="mv-win__place" title={address ?? undefined}>
            {address ?? `${pos.lat.toFixed(5)}, ${pos.lon.toFixed(5)}`}
          </span>
          <span className="mv-win__age">
            {online ? formatAge(seen, now) : `${UNIT_STATUS_LABEL[status]} · ${formatAge(seen, now)}`}
          </span>
        </footer>
      )}
    </article>
  );
}
