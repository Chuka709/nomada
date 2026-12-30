'use client';

// Нэг түлхүүрийн хэрэглээ: өдрийн хүсэлт, алдааны шалтгаан.
import { t } from '@/i18n/t';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Dialog } from '@/ui/dialogs';
import { type ApiKey, apiKeyUsage, type Usage } from './api-keys-api';
import { axisTop, count, errorShare, reason } from './usage';

const RANGES = [30, 90] as const;

export function UsageDialog({
  apiKey,
  onClose,
  onError,
}: {
  apiKey: ApiKey;
  onClose: () => void;
  onError: (err: unknown) => string;
}) {
  const [days, setDays] = useState<number>(30);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    apiKeyUsage(apiKey.id, days).then(
      (u) => {
        if (cancelled) return;
        setUsage(u);
        setError(null);
      },
      (err: unknown) => {
        if (!cancelled) setError(onError(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [apiKey.id, days, attempt, onError]);

  const requests = usage?.days.reduce((s, d) => s + d.requests, 0) ?? 0;
  const errors = usage?.days.reduce((s, d) => s + d.errors, 0) ?? 0;
  const failed = usage?.statuses.filter((s) => s.status >= 400) ?? [];

  return (
    <Dialog title={t('«{0}» — хэрэглээ', apiKey.name)} wide onClose={onClose}>
      <div className="nm-dialog__body ak-usage">
        <div className="nm-segmented" role="group" aria-label={t('Хугацаа')}>
          {RANGES.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={days === d}
              onClick={() => {
                setDays(d);
              }}
            >
              {t('{0} хоног', d)}
            </button>
          ))}
        </div>
        {error !== null && (
          <div role="alert">
            <p className="uf-dialog__error">{error}</p>
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm"
              onClick={() => {
                setAttempt((n) => n + 1);
              }}
            >
              {t('Дахин оролдох')}
            </button>
          </div>
        )}
        {error === null && usage === null && <p className="nm-muted">{t('Ачаалж байна…')}</p>}
        {error === null && usage !== null && requests === 0 && (
          <div className="nm-empty">
            <p className="nm-strong">{t('Сүүлийн {0} хоногт хүсэлт ирээгүй', usage.days.length)}</p>
            <p className="nm-muted">{t('Системдээ түлхүүрээ зөв оруулсан эсэхийг шалгана уу.')}</p>
          </div>
        )}
        {error === null && usage !== null && requests > 0 && (
          <>
            <dl className="ak-totals">
              <div>
                <dt>{t('Нийт хүсэлт')}</dt>
                <dd>{count(requests)}</dd>
              </div>
              <div>
                <dt>{t('Алдаатай#хүсэлт')}</dt>
                <dd>
                  {count(errors)} <span className="nm-muted">{errorShare(errors, requests)}</span>
                </dd>
              </div>
            </dl>
            <DayChart days={usage.days} />
            {failed.length > 0 && (
              <section aria-labelledby="ak-why">
                <h3 id="ak-why" className="ak-usage__title">
                  {t('Алдааны шалтгаан')}
                </h3>
                <ul className="ak-why">
                  {failed.map((s) => {
                    const r = reason(s.status);
                    return (
                      <li key={s.status}>
                        <span className="nm-num ak-why__code">{s.status}</span>
                        <span>
                          <span className="nm-strong">{r.title}</span>
                          <span className="nm-muted ar-table__text">{r.hint}</span>
                        </span>
                        <span className="nm-num">{count(s.requests)}</span>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
            <details className="ak-days">
              <summary>{t('Өдрөөр харах')}</summary>
              <table className="nm-table">
                <thead>
                  <tr>
                    <th>{t('Өдөр')}</th>
                    <th className="is-num">{t('Хүсэлт')}</th>
                    <th className="is-num">{t('Алдаатай#хүсэлт')}</th>
                  </tr>
                </thead>
                <tbody>
                  {usage.days
                    .filter((d) => d.requests > 0)
                    .reverse()
                    .map((d) => (
                      <tr key={d.date}>
                        <td className="nm-num">{d.date}</td>
                        <td className="is-num">{count(d.requests)}</td>
                        <td className="is-num">{count(d.errors)}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </details>
          </>
        )}
      </div>
      <div className="nm-dialog__footer">
        <Link href={`/settings/api-keys/reads?key=${apiKey.id}`} className="nm-btn nm-btn--ghost">
          {t('Юу уншсаныг харах')}
        </Link>
        <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
          {t('Хаах')}
        </button>
      </div>
    </Dialog>
  );
}

/** Өдрийн багана. Тоог нь доорх «Өдрөөр харах» хүснэгт давтдаг тул дэлгэц уншигчид зөвхөн хүснэгт. */
function DayChart({ days }: { days: Usage['days'] }) {
  const [at, setAt] = useState<string | null>(null);
  const top = axisTop(Math.max(...days.map((d) => d.requests)));
  const day = days.find((d) => d.date === at);
  const pct = (n: number) => `${String((n / top) * 100)}%`;
  return (
    <figure className="ak-chart" aria-hidden="true">
      <figcaption>
        {day ? (
          <span className="nm-num">
            {t(
              '{0}: {1} хүсэлт{2}',
              day.date,
              count(day.requests),
              day.errors > 0 && t(', {0} алдаатай', count(day.errors)),
            )}
          </span>
        ) : (
          <>
            <span className="ak-chart__key">{t('Амжилттай')}</span>
            <span className="ak-chart__key is-bad">{t('Алдаатай#хүсэлт')}</span>
          </>
        )}
      </figcaption>
      <span className="ak-chart__top nm-num">{count(top)}</span>
      <div
        className="ak-chart__plot"
        onPointerLeave={() => {
          setAt(null);
        }}
      >
        {days.map((d) => (
          <div
            key={d.date}
            className="ak-chart__day"
            onPointerEnter={() => {
              setAt(d.date);
            }}
          >
            {d.errors > 0 && <span className="is-bad" style={{ height: pct(d.errors) }} />}
            {d.requests > d.errors && <span style={{ height: pct(d.requests - d.errors) }} />}
          </div>
        ))}
      </div>
      <div className="ak-chart__dates nm-num">
        <span>{days[0]?.date}</span>
        <span>{days.at(-1)?.date}</span>
      </div>
    </figure>
  );
}
