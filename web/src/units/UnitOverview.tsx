'use client';
// Машины нэгдсэн хуудас: одоогийн байдал, өдрийн түүх, жолооч, анхааруулга, баримт, мэдрэгч, зураг. Засах маягт тусдаа
// (`/units/{id}/edit`). Хэсэг бүр өөрөө ачаална; эрхгүй хэсэг харагдахгүй.
import { t } from '@/i18n/t';
import Link from 'next/link';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { PointAddress } from '@/addresses/PointAddress';
import { listAlerts } from '@/alerts/alerts-api';
import { expiryOf } from '@/drivers/driver-form';
import { getDriver, listAssignments } from '@/drivers/drivers-api';
import { UnitDriver } from '@/drivers/UnitDriver';
import { call, parse } from '@/geofences/geofence-api';
import { GapRow } from '@/network/GapRow';
import { Photos } from '@/places/Photos';
import PanelSensors from '@/sensors/PanelSensors';
import { lastValues } from '@/sensors/sensor-api';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { ShareButton } from '@/share/ShareButton';
import { useSource } from '@/today/use-source';
import { distance, speedUnit } from '@/ui/units';
import { UnitBadge } from '@/ui/UnitBadge';
import { UNIT_STATUS_LABEL } from '@/ui/unit-visuals';
import { whenText } from '@/ui/when';
import { DayStory } from './DayStory';
import { documentName, expiryText, listDocuments } from './documents-api';
import { listMaintenance, shortText } from './maintenance-api';
import { mapLink } from './map-link';
import { ApiUnit, canConfigureUnits } from './unit-form';
import { defaultIcon } from './unit-info';
import { lastSeenMs, statusOf, UnitState } from './unit-state';
import { formatAge } from './units-list';

const LIVE_MS = 15_000;
const MINUTE = 60_000;
const SLOW_MS = 10 * MINUTE;
const WEEK_MS = 7 * 86_400_000;

export default function UnitOverview({ unitId }: { unitId: string }) {
  const id = encodeURIComponent(unitId);
  const unit = useSource(
    useCallback(async () => parse(ApiUnit, await call(`units/${id}`, {}, fetch)), [id]),
    SLOW_MS,
  ).source;
  const state = useSource(
    useCallback(async () => parse(UnitState, await call(`units/${id}/state`, {}, fetch)), [id]),
    LIVE_MS,
  ).source;
  const [canEdit, setCanEdit] = useState(false);
  useEffect(() => {
    let gone = false;
    void canConfigureUnits().then((ok) => {
      if (!gone) setCanEdit(ok);
    });
    return () => {
      gone = true;
    };
  }, []);

  if (unit.state === 'blocked') return <TenantBlockedNotice block={unit.block} />;
  if (unit.state === 'hidden' || unit.state === 'failed')
    return (
      <div className="nm-empty" role="alert">
        <p>
          {unit.state === 'hidden' || unit.status === 404
            ? t('Машин олдсонгүй эсвэл харах эрх танд алга')
            : t('Машины мэдээллийг ачаалж чадсангүй. Хуудсыг дахин ачаална уу.')}
        </p>
        <Link href="/units" className="nm-btn nm-btn--secondary nm-btn--sm">
          {t('Машинууд')}
        </Link>
      </div>
    );
  if (unit.state === 'loading') return <p className="nm-muted unit-view__msg">{t('Ачаалж байна…')}</p>;

  const u = unit.data;
  const s = state.state === 'ready' ? state.data : null;
  const now = state.state === 'ready' ? state.at : unit.at;
  const status = s && s.connection.status !== 'never_connected' ? statusOf(s) : 'never';
  const seen = s && lastSeenMs(s);
  const about = [u.plate_number !== u.name && u.plate_number, [u.make, u.model].filter(Boolean).join(' '), u.year]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="unit-view">
      <div className="unit-view__in">
        <header className="unit-view__head">
          <UnitBadge
            icon={u.icon ?? defaultIcon(u.type)}
            color={u.color}
            {...(s ? { status, course: s.position?.course_deg ?? 0 } : {})}
            size="lg"
          />
          <div>
            <h1>{u.name}</h1>
            {about && <p className="nm-muted">{about}</p>}
          </div>
          <div className="unit-view__acts">
            <Link href={mapLink(unitId)} className="nm-btn nm-btn--primary">
              {t('Газрын зураг')}
            </Link>
            <Link href={mapLink(unitId, 'track')} className="nm-btn nm-btn--secondary">
              {t('Явсан зам')}
            </Link>
            <Link href={`/units/${id}/messages`} className="nm-btn nm-btn--secondary">
              {t('Мессеж')}
            </Link>
            <ShareButton target={{ unit_id: unitId }} title="" />
            {canEdit && (
              <Link href={`/units/${id}/edit`} className="nm-btn nm-btn--secondary">
                {t('Засах')}
              </Link>
            )}
          </div>
        </header>

        <div className="unit-view__cols">
          <DayStory key={unitId} unitId={unitId} />
          <div className="unit-view__side">
            <section>
              <h2>{t('Одоо')}</h2>
              {state.state === 'failed' ? (
                <p className="nm-muted">{t('Төлөвийг ачаалж чадсангүй')}</p>
              ) : state.state === 'loading' ? (
                <p className="nm-muted">{t('Ачаалж байна…')}</p>
              ) : (
                <dl className="nm-dl">
                  <dt>{t('Төлөв')}</dt>
                  <dd>
                    {UNIT_STATUS_LABEL[status]}
                    {status === 'moving' && s?.position?.speed_kmh != null && (
                      <>
                        , {Math.round(distance(s.position.speed_kmh))} {speedUnit()}
                      </>
                    )}
                  </dd>
                  <dt>{t('Сүүлийн мессеж')}</dt>
                  <dd>
                    {seen === null ? (
                      t('Ирээгүй')
                    ) : (
                      <>
                        {formatAge(seen, now)}
                        <span className="nm-muted"> · {whenText(new Date(seen).toISOString(), new Date(now))}</span>
                      </>
                    )}
                  </dd>
                  {s?.position && (
                    <>
                      <dt>{status === 'moving' ? t('Байршил') : t('Сүүлийн байршил')}</dt>
                      <dd>
                        <PointAddress at={s.position} />
                      </dd>
                    </>
                  )}
                  {status === 'offline' && <GapRow key={unitId} unitId={unitId} />}
                </dl>
              )}
              <UnitDriver unitId={unitId} />
              <Licence unitId={unitId} />
            </section>
            <Alerts unitId={unitId} />
            <Maintenance unitId={unitId} />
            <Documents unitId={unitId} />
            <Sensors unitId={unitId} />
            <Photos kind="units" id={unitId} name={u.name} canEdit={false} limit={3} />
          </div>
        </div>
      </div>
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

/** Одоогийн жолоочийн үнэмлэх дууссан, дуусах дөхсөн бол. */
function Licence({ unitId }: { unitId: string }) {
  const { source } = useSource(
    useCallback(async () => {
      const [a] = (await listAssignments({ unit: unitId, current: true, limit: 1 })).data;
      return a ? (await getDriver(a.driver.id)).licence_expires_on : null;
    }, [unitId]),
    SLOW_MS,
  );
  const e = source.state === 'ready' ? expiryOf(source.data, new Date(source.at)) : null;
  if (!e || e.level === 'ok') return null;
  return (
    <p className="unit-view__warn" data-level={e.level}>
      {t('Жолоочийн үнэмлэх: {0}', e.text)}
    </p>
  );
}

function Alerts({ unitId }: { unitId: string }) {
  const { source } = useSource(
    useCallback(
      () =>
        listAlerts({
          status: 'all',
          unit_id: unitId,
          from: new Date(Date.now() - WEEK_MS).toISOString(),
          limit: 5,
        }),
      [unitId],
    ),
    MINUTE,
  );
  if (source.state !== 'ready') return null;
  const { data } = source.data;
  return (
    <Block title={t('Сүүлийн 7 хоногийн анхааруулга')}>
      {data.length === 0 ? (
        <p className="nm-muted">{t('Анхааруулга гараагүй')}</p>
      ) : (
        <ul className="unit-view__list">
          {data.map((a) => (
            <li key={a.id}>
              <Link href={`/alerts?id=${a.id}`}>{a.rule_name}</Link>
              <span className="nm-muted nm-num">{whenText(a.started_at, new Date(source.at))}</span>
            </li>
          ))}
        </ul>
      )}
    </Block>
  );
}

function Maintenance({ unitId }: { unitId: string }) {
  const { source } = useSource(
    useCallback(() => listMaintenance({ unit: unitId }, null, 5), [unitId]),
    SLOW_MS,
  );
  if (source.state !== 'ready') return null;
  const { data } = source.data;
  return (
    <Block title={t('Засвар үйлчилгээ')}>
      {data.length > 0 && (
        <ul className="unit-view__list">
          {data.map((p) => (
            <li key={p.id} data-state={p.state}>
              <span>{p.name}</span>
              <span className="nm-muted">{shortText(p)}</span>
            </li>
          ))}
        </ul>
      )}
      <Link href={`/units/maintenance?unit=${unitId}`} className="nm-btn nm-btn--ghost nm-btn--sm">
        {data.length > 0 ? t('Засвар, түүхийг харах') : t('Засвар нэмэх')}
      </Link>
    </Block>
  );
}

function Documents({ unitId }: { unitId: string }) {
  const { source } = useSource(
    useCallback(() => listDocuments({ unit: unitId }, null, 5), [unitId]),
    SLOW_MS,
  );
  if (source.state !== 'ready') return null;
  const { data } = source.data;
  return (
    <Block title={t('Баримт бичиг')}>
      {data.length === 0 ? (
        <p className="nm-muted">{t('Баримт бүртгээгүй')}</p>
      ) : (
        <ul className="unit-view__list">
          {data.map((d) => (
            <li key={d.id} data-state={d.state}>
              <span>{documentName(d)}</span>
              <span className="nm-muted">{expiryText(d)}</span>
            </li>
          ))}
        </ul>
      )}
    </Block>
  );
}

function Sensors({ unitId }: { unitId: string }) {
  const { source } = useSource(
    useCallback(async () => (await lastValues(unitId)) ?? [], [unitId]),
    MINUTE / 2,
  );
  if (source.state !== 'ready' || source.data.length === 0) return null;
  return (
    <Block title={t('Мэдрэгч#олон')}>
      <PanelSensors unitId={unitId} list={source.data} now={source.at} />
    </Block>
  );
}
