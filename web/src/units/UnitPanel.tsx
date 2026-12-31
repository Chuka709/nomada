'use client';
// Сонгосон машины самбар (M01, дизайн: ScreenMonitoring): «Тойм» — төлөв, өнөөдрийн зам, мэдрэгч; «Команд».
// Байршил, хурд store-оос бодит цагаар; өнөөдрийн зам, мэдрэгч хугацаагаар дахин татагдана.
import { localeTag, t } from '@/i18n/t';
import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import { useStore } from 'zustand';
import { canSendCommands } from '@/commands/commands-api';
import CommandPanel from '@/commands/CommandPanel';
import { PointAddress } from '@/addresses/PointAddress';
import { UnitDriver } from '@/drivers/UnitDriver';
import { GeofencesError } from '@/geofences/geofence-api';
import { loadMessages, localTime, MAX_RANGE_MS, type Message } from '@/messages/messages-api';
import { Photos } from '@/places/Photos';
import PanelSensors from '@/sensors/PanelSensors';
import { type LastValue, lastValues } from '@/sensors/sensor-api';
import { loadTrack, presetRange, TrackError } from '@/track/track-api';
import { UnitBadge } from '@/ui/UnitBadge';
import { UNIT_STATUS_LABEL } from '@/ui/unit-visuals';
import { distance, distanceUnit, speedUnit } from '@/ui/units';
import { AuthRequiredError } from './load-states';
import { iconOf } from './unit-info';
import { GapRow } from '@/network/GapRow';
import { networkText } from '@/network/network-text';
import { type DaySummary, daySummary, formatHours, sensorRows } from './unit-panel';
import { isLive, lastSeenMs, statusOf } from './unit-state';
import { formatAge } from './units-list';
import type { UnitsStore } from './units-store';

const PARAMS_EVERY_MS = 60_000;
const SENSORS_EVERY_MS = 30_000;
const DAY_EVERY_MS = 5 * 60_000;
const AGE_EVERY_MS = 10_000;

interface Props {
  unitId: string;
  store: UnitsStore;
  following: boolean;
  onFollow: (on: boolean) => void;
  trackOpen: boolean;
  onTrack: (open: boolean) => void;
  onClose: () => void;
  onAuthRequired: () => void;
}

/** Эхлээд болон `ms` тутамд ажиллуулна; хуудас нуугдсан үед алгасна. */
function every(ms: number, run: (signal: AbortSignal) => void): () => void {
  const ctl = new AbortController();
  run(ctl.signal);
  const timer = setInterval(() => {
    if (!document.hidden) run(ctl.signal);
  }, ms);
  return () => {
    ctl.abort();
    clearInterval(timer);
  };
}

export default function UnitPanel({
  unitId,
  store,
  following,
  onFollow,
  trackOpen,
  onTrack,
  onClose,
  onAuthRequired,
}: Props) {
  const id = useId();
  const state = useStore(store, (s) => s.units.get(unitId));
  const info = useStore(store, (s) => s.info.get(unitId));
  const [tab, setTab] = useState<'overview' | 'commands'>('overview');
  const [canCommand, setCanCommand] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // undefined — ачаалж байна, null — татаж чадсангүй.
  const [day, setDay] = useState<DaySummary | null | undefined>(undefined);
  const [last, setLast] = useState<Message | null>(null);
  const [sensors, setSensors] = useState<LastValue[]>([]);
  const network = last && networkText(last.network);

  useEffect(
    () =>
      every(AGE_EVERY_MS, () => {
        setNow(Date.now());
      }),
    [],
  );
  useEffect(() => {
    let cancelled = false;
    canSendCommands().then(
      (ok) => {
        if (!cancelled) setCanCommand(ok);
      },
      (err: unknown) => {
        console.warn('Командын эрх шалгаж чадсангүй:', err);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(
    () =>
      every(DAY_EVERY_MS, (signal) => {
        const { from, to } = presetRange('today', new Date());
        loadTrack(unitId, from, to, { signal }).then(
          (tr) => {
            if (!signal.aborted) setDay(daySummary(tr));
          },
          (err: unknown) => {
            if (signal.aborted) return;
            if (err instanceof TrackError && err.status === 401) onAuthRequired();
            else setDay(null);
          },
        );
      }),
    [unitId, onAuthRequired],
  );
  useEffect(
    () =>
      every(PARAMS_EVERY_MS, (signal) => {
        const to = new Date();
        loadMessages(unitId, { from: new Date(to.getTime() - MAX_RANGE_MS), to }, 'desc', null, {
          signal,
          limit: 1,
        }).then(
          (page) => {
            if (!signal.aborted) setLast(page.data[0] ?? null);
          },
          (err: unknown) => {
            if (signal.aborted) return;
            if (err instanceof AuthRequiredError) onAuthRequired();
            // Мэдрэгчийн хэсэг л харагдахгүй — бусад нь ажиллана.
            else console.warn('Сүүлийн мессеж ачаалагдсангүй:', err);
          },
        );
      }),
    [unitId, onAuthRequired],
  );
  useEffect(
    () =>
      every(SENSORS_EVERY_MS, (signal) => {
        lastValues(unitId).then(
          (list) => {
            // null: түр мэдэгдэхгүй — өмнөх утга хэмжсэн хугацаатайгаа үлдэнэ.
            if (!signal.aborted && list) setSensors(list);
          },
          (err: unknown) => {
            if (signal.aborted) return;
            if (err instanceof GeofencesError && err.status === 401) onAuthRequired();
            else console.warn('Мэдрэгчийн утга ачаалагдсангүй:', err);
          },
        );
      }),
    [unitId, onAuthRequired],
  );

  const pos = state?.position ?? null;
  const status = !state || state.connection.status === 'never_connected' ? 'never' : statusOf(state);
  const seen = state ? lastSeenMs(state) : null;
  const name = info?.name ?? unitId.slice(0, 8);
  const dayValue = (f: (d: DaySummary) => string): string => (day ? f(day) : day === null ? '—' : '…');

  return (
    <section aria-label={t('{0}: дэлгэрэнгүй', name)} className="nm-panel unit-panel" data-track={trackOpen}>
      <header className="nm-panel__header">
        <UnitBadge icon={iconOf(info)} color={info?.color} status={status} course={pos?.course_deg ?? 0} />
        <div className="unit-panel__name">
          <h2 className="nm-panel__title">
            <Link href={`/units/${unitId}`}>{name}</Link>
          </h2>
          {info?.plate_number && info.plate_number !== name && <p className="nm-muted nm-num">{info.plate_number}</p>}
        </div>
        <button
          type="button"
          className="nm-btn nm-btn--ghost nm-btn--icon nm-btn--sm"
          onClick={onClose}
          aria-label={t('Хаах')}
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
      {canCommand && (
        <div className="unit-panel__tabs" role="group" aria-label={t('Хэсэг')}>
          {(
            [
              ['overview', t('Тойм')],
              ['commands', t('Команд')],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={tab === key}
              aria-controls={`${id}-body`}
              onClick={() => {
                setTab(key);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="nm-panel__body unit-panel__body" id={`${id}-body`}>
        {tab === 'commands' ? (
          <CommandPanel unitId={unitId} onAuthRequired={onAuthRequired} />
        ) : (
          <>
            <div className="unit-panel__kpis">
              <div>
                <span>{t('Хурд')}</span>
                {/* Холболт, GPS-гүй машины сүүлийн хурд одоогийнх биш. */}
                <b>
                  {isLive(status) ? Math.round(distance(pos?.speed_kmh ?? 0)) : '—'}
                  <small> {speedUnit()}</small>
                </b>
              </div>
              <div>
                <span>{t('Өнөөдөр')}</span>
                <b>
                  {dayValue((d) => distance(d.km).toLocaleString(localeTag(), { maximumFractionDigits: 1 }))}
                  <small> {distanceUnit()}</small>
                </b>
              </div>
              <div>
                <span title={t('Өнөөдөр замд явсан хугацаа, зогсолтыг хассан')}>{t('Замд')}</span>
                <b>{dayValue((d) => formatHours(d.drivingMs))}</b>
              </div>
            </div>
            <UnitDriver unitId={unitId} />
            <dl className="nm-dl">
              <dt>{t('Төлөв')}</dt>
              <dd>{UNIT_STATUS_LABEL[status]}</dd>
              {status === 'no_gps' && state?.no_fix_since && (
                <>
                  <dt>{t('GPS дохиогүй')}</dt>
                  <dd>
                    {formatAge(Date.parse(state.no_fix_since), now)}
                    <span className="nm-muted"> · {localTime(state.no_fix_since).slice(0, 16)}</span>
                  </dd>
                </>
              )}
              {info?.tags && info.tags.length > 0 && (
                <>
                  <dt>{t('Шошго')}</dt>
                  <dd className="nm-tags">
                    {info.tags.map((x) => (
                      <span className="nm-tag" key={x}>
                        {x}
                      </span>
                    ))}
                  </dd>
                </>
              )}
              <dt>{t('Сүүлийн мессеж')}</dt>
              <dd>
                {seen === null ? (
                  t('Ирээгүй')
                ) : (
                  <>
                    {formatAge(seen, now)}
                    <span className="nm-muted"> · {localTime(new Date(seen).toISOString()).slice(0, 16)}</span>
                  </>
                )}
              </dd>
              {pos && (
                <>
                  <dt>{status === 'no_gps' ? t('Сүүлийн байршил') : t('Байршил')}</dt>
                  <dd>
                    <PointAddress key={unitId} at={pos} />
                  </dd>
                </>
              )}
              {status === 'offline' && <GapRow key={unitId} unitId={unitId} />}
              {network !== null && <SensorRow label={t('Сүлжээ')} value={network} />}
              {sensorRows(
                last?.params ?? {},
                sensors.map((s) => s.kind),
              ).map((s) => (
                <SensorRow key={s.name} label={s.label} value={s.value} />
              ))}
            </dl>
            <Photos key={unitId} kind="units" id={unitId} name={name} canEdit={false} limit={3} />
            {sensors.length > 0 && <PanelSensors unitId={unitId} list={sensors} now={now} />}
          </>
        )}
      </div>
      {/* Гүйлгэх хэсгээс гадна: намхан дэлгэцэд ч үргэлж харагдана. */}
      {tab === 'overview' && (
        <div className="unit-panel__actions">
          <button
            type="button"
            className="nm-btn nm-btn--primary nm-btn--sm"
            aria-pressed={trackOpen}
            onClick={() => {
              onTrack(!trackOpen);
            }}
          >
            {t('Явсан зам')}
          </button>
          <button
            type="button"
            className="nm-btn nm-btn--secondary nm-btn--sm"
            aria-pressed={following}
            disabled={!pos}
            title={t('Газрын зураг машиныг дагаж хөдөлнө. Зургийг чирэхэд зогсоно')}
            onClick={() => {
              onFollow(!following);
            }}
          >
            {following ? t('Дагаж байна') : t('Дагах')}
          </button>
          <Link className="nm-btn nm-btn--secondary nm-btn--sm" href={`/units/${encodeURIComponent(unitId)}/messages`}>
            {t('Мессеж')}
          </Link>
        </div>
      )}
    </section>
  );
}

function SensorRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  );
}
