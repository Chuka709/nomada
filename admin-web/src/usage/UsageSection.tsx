'use client';
// Нэг байгууллагын хэрэглээ: дүн нь доорх графикийг сонгоно.
import { useCallback, useState } from 'react';
import { axisTop, count } from '@/api-keys/usage';
import { useLoad } from '@/lib/use-load';
import { Problem } from '@/ui/Problem';
import { Section } from '@/ui/Section';
import { RangePicker } from './RangePicker';
import { tenantUsage, type UsageDay } from './usage-api';
import { type Metric, METRICS } from './usage-text';

export function UsageSection({ tenant }: { tenant: string }) {
  const [days, setDays] = useState<number>(30);
  const [metric, setMetric] = useState<Metric>('messages');
  const load = useCallback(() => tenantUsage(tenant, days), [tenant, days]);
  const { data, error, reload } = useLoad(load);
  const current = METRICS.find((m) => m.key === metric) ?? METRICS[0];
  const used = data?.filter((d) => METRICS.some((m) => m.of(d) > 0)) ?? [];

  return (
    <Section title="Хэрэглээ" action={<RangePicker value={days} onChange={setDays} />}>
      {error && <Problem text={error} onRetry={reload} />}
      {!data && !error && (
        <p className="nm-muted" role="status">
          Ачаалж байна…
        </p>
      )}
      {data && used.length === 0 && <p className="nm-muted">Сүүлийн {days} хоногт хэрэглээ алга.</p>}
      {data && used.length > 0 && (
        <>
          <div className="us-totals" role="group" aria-label="Графикт харуулах хэмжүүр">
            {METRICS.map((m) => (
              <button
                key={m.key}
                type="button"
                aria-pressed={m.key === metric}
                onClick={() => {
                  setMetric(m.key);
                }}
              >
                <span>{m.label}</span>
                <strong>{count(data.reduce((n, d) => n + m.of(d), 0))}</strong>
              </button>
            ))}
          </div>
          <DayChart days={data} label={current.label} of={current.of} />
          <details className="us-days">
            <summary>Өдрөөр харах</summary>
            <div className="ad-table">
              <table className="nm-table">
                <thead>
                  <tr>
                    <th>Өдөр</th>
                    <th className="is-num">Машин</th>
                    {METRICS.map((m) => (
                      <th key={m.key} className="is-num">
                        {m.label}
                      </th>
                    ))}
                    <th className="is-num">И-мэйл</th>
                    <th className="is-num">Telegram</th>
                    <th className="is-num">Push</th>
                    <th className="is-num">Webhook</th>
                  </tr>
                </thead>
                <tbody>
                  {used.toReversed().map((d) => (
                    <tr key={d.day}>
                      <td className="nm-num">{d.day}</td>
                      {[
                        d.units,
                        ...METRICS.map((m) => m.of(d)),
                        d.alert_emails,
                        d.alert_telegrams,
                        d.alert_pushes,
                        d.webhooks,
                      ].map((n, i) => (
                        <td key={i} className="is-num">
                          {count(n)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </Section>
  );
}

/** Тоог нь доорх хүснэгт давтдаг тул дэлгэц уншигчид зөвхөн хүснэгт. */
function DayChart({ days, label, of }: { days: UsageDay[]; label: string; of: (d: UsageDay) => number }) {
  const [at, setAt] = useState<string | null>(null);
  const top = axisTop(Math.max(...days.map(of)));
  const last = days.at(-1);
  const day = days.find((d) => d.day === at);
  return (
    <figure className="us-chart" aria-hidden="true">
      <figcaption className="nm-num">
        {day ? `${day.day}: ${count(of(day))}${day === last ? ' (өнөөдөр, дуусаагүй)' : ''}` : `${label}, өдрөөр`}
      </figcaption>
      <span className="us-chart__axis nm-num">{count(top)}</span>
      <div
        className="us-chart__plot"
        onPointerLeave={() => {
          setAt(null);
        }}
      >
        {days.map((d) => (
          <div
            key={d.day}
            className={d === last ? 'is-today' : undefined}
            onPointerEnter={() => {
              setAt(d.day);
            }}
          >
            {of(d) > 0 && <span style={{ height: `${String((of(d) / top) * 100)}%` }} />}
          </div>
        ))}
      </div>
      <div className="us-chart__axis us-chart__dates nm-num">
        <span>{days[0]?.day}</span>
        <span>Өнөөдөр</span>
      </div>
    </figure>
  );
}
