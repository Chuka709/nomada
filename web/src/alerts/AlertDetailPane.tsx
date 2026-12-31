'use client';

// Нэг анхааруулга: байршил, баримт, хариуцагч, тайлбар, түүх.
import { t } from '@/i18n/t';
import type { Map as MlMap, Marker } from 'maplibre-gl';
import Link from 'next/link';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { PointAddress } from '@/addresses/PointAddress';
import MongoliaMap from '@/map/MongoliaMap';
import { GapRow } from '@/network/GapRow';
import { CHANNEL_LABEL, deliveryText } from '@/notifications/delivery-text';
import { UnitBadge } from '@/ui/UnitBadge';
import { defaultIcon } from '@/units/unit-info';
import { speedText } from '@/ui/units';
import { ARRIVED } from './alert-events';
import { AlertSteps } from './AlertSteps';
import { actionText, lengthText, sensorLimit, sensorValue, whenText } from './alert-list';
import { acknowledgeAlerts, type Person } from './alerts-api';
import { type AlertDetail, assignAlert, commentAlert, getAlert, listAssignees, setAlertStep } from './alert-detail-api';
import { isOffline, ruleText, SEVERITY_LABEL } from './rule-form';
import { mapLink } from '@/units/map-link';

const REFRESH_MS = 30_000;
const MAX_COMMENT = 1000;

export function AlertDetailPane({
  id,
  onClose,
  onChanged,
  onAcknowledged,
  onError,
}: {
  id: string;
  onClose: () => void;
  onChanged: () => void;
  onAcknowledged: (ids: string[]) => void;
  onError: (err: unknown) => string;
}) {
  const [alert, setAlert] = useState<AlertDetail | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [people, setPeople] = useState<Person[] | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Хэрэглэгчийн үйлдлийн хариу ирсний дараа түүнээс өмнө асуусан хуучин хариуг хаяна.
  const version = useRef(0);

  const refresh = useCallback(
    async (quiet: boolean) => {
      const v = version.current;
      try {
        const a = await getAlert(id);
        if (v !== version.current) return;
        setAlert(a);
        setFailed(null);
      } catch (err) {
        if (v !== version.current) return;
        const message = onError(err);
        if (!quiet) setFailed(message);
      }
    },
    [id, onError],
  );
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- хариу ирсний дараа л төлөв өөрчилнө
    void refresh(false);
    const quietly = () => void refresh(true);
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') quietly();
    }, REFRESH_MS);
    window.addEventListener(ARRIVED, quietly);
    return () => {
      version.current += 1;
      clearInterval(timer);
      window.removeEventListener(ARRIVED, quietly);
    };
  }, [refresh]);

  const canAct = alert?.can_act ?? false;
  useEffect(() => {
    if (!canAct) return;
    listAssignees(id).then(setPeople, () => {
      setPeople([]);
    });
  }, [id, canAct]);

  const run = async (f: () => Promise<AlertDetail>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const a = await f();
      version.current += 1;
      setAlert(a);
      return true;
    } catch (err) {
      setError(onError(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!alert) {
    return (
      <section className="al-detail al-detail--none" aria-label={t('Дэлгэрэнгүй')}>
        {failed === null ? (
          <p className="nm-muted">{t('Ачаалж байна…')}</p>
        ) : (
          <div className="nm-empty" role="alert">
            <p>{failed}</p>
            <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" onClick={() => void refresh(false)}>
              {t('Дахин оролдох')}
            </button>
            <button type="button" className="nm-btn nm-btn--ghost nm-btn--sm" onClick={onClose}>
              {t('Хаах')}
            </button>
          </div>
        )}
      </section>
    );
  }

  const now = new Date();
  // Хариуцагч жагсаалтад байхгүй болсон ч (эрх нь хасагдсан) нэр нь харагдана.
  const options =
    alert.assignee && !(people ?? []).some((p) => p.id === alert.assignee?.id)
      ? [alert.assignee, ...(people ?? [])]
      : (people ?? []);
  return (
    <section className="al-detail" aria-label={t('Дэлгэрэнгүй')}>
      <header className="al-detail__head">
        <button type="button" className="nm-btn nm-btn--ghost nm-btn--sm al-back" onClick={onClose}>
          {t('← Жагсаалт')}
        </button>
        <span className={`al-bar is-${alert.severity}`} aria-hidden="true" />
        <div>
          <h2>{alert.rule_name}</h2>
          <p className="nm-muted nm-num">
            {SEVERITY_LABEL[alert.severity]} · {whenText(alert.fired_at, now)}
          </p>
        </div>
        <div className="al-detail__act">
          <Link className="nm-btn nm-btn--secondary nm-btn--sm" href={mapLink(alert.unit.id)}>
            {t('Газрын зурагт нээх')}
          </Link>
          {canAct && alert.acknowledged_at === null && (
            <button
              type="button"
              className="nm-btn nm-btn--primary nm-btn--sm"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await acknowledgeAlerts([id]);
                  onAcknowledged([id]);
                  return getAlert(id);
                })
              }
            >
              {t('Хүлээн авах')}
            </button>
          )}
        </div>
      </header>
      <div className="al-detail__body">
        {error && (
          <p className="al-notice is-bad" role="alert">
            {error}
          </p>
        )}
        {alert.message && <p className="al-message">{alert.message}</p>}
        <AlertSteps
          steps={alert.steps}
          canAct={canAct}
          busy={busy}
          onSet={(step, done) => {
            void run(() => setAlertStep(id, step, done)).then((ok) => {
              if (ok) onChanged();
            });
          }}
        />
        {alert.location ? (
          <AlertMap lat={alert.location.lat} lon={alert.location.lon} severity={alert.severity} />
        ) : (
          <p className="al-notice">{t('Байршил мэдэгдэхгүй: төхөөрөмж GPS барихаас өмнө илгээсэн.')}</p>
        )}
        <dl className="nm-dl al-facts">
          <dt>{t('Машин')}</dt>
          <dd>
            <UnitBadge icon={alert.unit.icon ?? defaultIcon(alert.unit.type)} color={alert.unit.color} size="sm" />
            <Link href={`/units/${alert.unit.id}`}>{alert.unit.name}</Link>
            {alert.unit.plate_number && <span className="nm-muted">{alert.unit.plate_number}</span>}
          </dd>
          {alert.route_id && (
            <>
              <dt>{t('Маршрут#нэг')}</dt>
              <dd>
                <Link href={`/routes?route=${alert.route_id}`}>{t('Маршрутыг нээх')}</Link>
              </dd>
            </>
          )}
          {alert.conditions.length > 0 && (
            <>
              <dt>{t('Нөхцөл')}</dt>
              <dd>
                {ruleText({
                  match: alert.match,
                  conditions: alert.conditions,
                  scope: { all: true, unit_ids: [], group_ids: [] },
                  schedule: null,
                  min_duration_s: 0,
                  cooldown_s: 0,
                })}
              </dd>
            </>
          )}
          {/* Маршрутын мэдэгдэл нэг агшных: үргэлжлэх хугацаагүй. */}
          {!alert.route_id && (
            <>
              <dt>{t('Эхэлсэн')}</dt>
              <dd>{whenText(alert.started_at, now)}</dd>
              <dt>{t('Үргэлжилсэн')}</dt>
              <dd>{lengthText(alert)}</dd>
            </>
          )}
          {alert.sensors.map((s) => (
            <Fragment key={`${s.name}${s.op}`}>
              <dt>{s.name}</dt>
              <dd>
                <span className="nm-strong nm-num">{sensorValue(s)}</span>
                <span className="nm-muted nm-num">{sensorLimit(s, alert.ended_at !== null)}</span>
              </dd>
            </Fragment>
          ))}
          {alert.max_speed_kmh !== null && alert.max_speed_kmh > 0 && (
            <>
              <dt>{t('Дээд хурд')}</dt>
              <dd>{speedText(alert.max_speed_kmh)}</dd>
            </>
          )}
          {alert.location && (
            <>
              <dt>{t('Байршил')}</dt>
              <dd>
                <PointAddress key={alert.id} at={alert.location} />
              </dd>
            </>
          )}
          {alert.ended_at === null && isOffline(alert.conditions) && (
            <GapRow key={`gap-${alert.id}`} unitId={alert.unit.id} />
          )}
          {alert.superseded_at && (
            <>
              <dt>{t('Хасагдсан')}</dt>
              <dd>
                {t('Дүрмийг дахин тооцоход таарахаа больсон тул жагсаалтад байхгүй')}
                <span className="nm-muted">{whenText(alert.superseded_at, now)}</span>
              </dd>
            </>
          )}
          {(alert.recomputed || alert.late) && (
            <>
              <dt>{t('Тэмдэглэл')}</dt>
              <dd>
                {alert.recomputed
                  ? t('Дүрмийг өнгөрсөн хугацаанд дахин тооцоход үүссэн, хэнд ч мэдэгдээгүй')
                  : t('Хожуу мэдсэн: машин мэдээллээ хоцорч илгээсэн эсвэл систем түр зогссон байсан')}
              </dd>
            </>
          )}
          {alert.acknowledged_by && alert.acknowledged_at && (
            <>
              <dt>{t('Хүлээн авсан')}</dt>
              <dd>
                {alert.acknowledged_by.name}
                <span className="nm-muted">{whenText(alert.acknowledged_at, now)}</span>
              </dd>
            </>
          )}
          <dt id="al-assignee">{t('Хариуцагч')}</dt>
          <dd>
            {canAct ? (
              <select
                className="nm-select"
                aria-labelledby="al-assignee"
                value={alert.assignee?.id ?? ''}
                disabled={busy || people === null}
                onChange={(e) => {
                  const user = e.target.value || null;
                  void run(() => assignAlert(id, user)).then((ok) => {
                    if (ok) onChanged();
                  });
                }}
              >
                <option value="">{t('Хариуцагчгүй')}</option>
                {options.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            ) : (
              (alert.assignee?.name ?? t('Хариуцагчгүй'))
            )}
          </dd>
        </dl>
        {alert.deliveries.length > 0 && (
          <div>
            <h3>{t('Мэдэгдэл')}</h3>
            <ul className="al-history">
              {alert.deliveries.map((d) => (
                <li key={`${d.channel}-${d.recipient}-${d.at}`}>
                  <span>
                    <span className="nm-strong">{d.recipient}</span> · {CHANNEL_LABEL[d.channel] ?? d.channel}
                    {d.fallback && t(' (Telegram хүрээгүй тул)')}
                  </span>
                  <time className="nm-muted nm-num" dateTime={d.at}>
                    {whenText(d.at, now)}
                  </time>
                  <p className={`nt-status is-${d.status}`}>{deliveryText(d)}</p>
                </li>
              ))}
            </ul>
          </div>
        )}
        {alert.actions.length > 0 && (
          <div>
            <h3>{t('Түүх')}</h3>
            <ol className="al-history">
              {alert.actions.map((a) => (
                <li key={a.id}>
                  <span>
                    <span className="nm-strong">{a.user.name}</span> {actionText(a)}
                  </span>
                  <time className="nm-muted nm-num" dateTime={a.at}>
                    {whenText(a.at, now)}
                  </time>
                  {a.comment && <p>{a.comment}</p>}
                </li>
              ))}
            </ol>
          </div>
        )}
        {canAct && (
          <form
            className="al-comment"
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => commentAlert(id, comment.trim())).then((ok) => {
                if (!ok) return;
                setComment('');
                onChanged();
              });
            }}
          >
            <label className="nm-field">
              <span className="nm-field__label">{t('Тайлбар нэмэх')}</span>
              <textarea
                className="nm-input"
                rows={2}
                maxLength={MAX_COMMENT}
                placeholder={t('Жолоочтой ярьсан, шалтгаан…')}
                value={comment}
                onChange={(e) => {
                  setComment(e.target.value);
                }}
              />
            </label>
            <button
              type="submit"
              className="nm-btn nm-btn--secondary nm-btn--sm"
              disabled={busy || comment.trim() === ''}
            >
              {t('Хадгалах')}
            </button>
          </form>
        )}
      </div>
    </section>
  );
}

function AlertMap({ lat, lon, severity }: { lat: number; lon: number; severity: AlertDetail['severity'] }) {
  const marker = useRef<Marker | null>(null);
  // Байрлал өөрчлөгдөхгүй: өөр анхааруулга сонгоход хэсэг бүхэлдээ шинээр үүснэ (key).
  const [onReady] = useState(() => (map: MlMap) => {
    void import('maplibre-gl').then((ml) => {
      const el = document.createElement('span');
      el.className = `al-pin is-${severity}`;
      marker.current = new ml.Marker({ element: el }).setLngLat([lon, lat]).addTo(map);
    });
  });
  useEffect(
    () => () => {
      marker.current?.remove();
    },
    [],
  );
  return (
    <div className="al-map" role="group" aria-label={t('Анхааруулга эхэлсэн байршил')}>
      <MongoliaMap center={[lon, lat]} zoom={14} show3DButton={false} onReady={onReady} />
    </div>
  );
}
