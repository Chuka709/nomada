'use client';

// Тайлангийн график. Утгыг сервер хүснэгтийн мөрөөс тооцсон (PDF-д мөн адил). HTML багана: өргөнийг хэмжих, график сан
// хэрэггүй. Нарийн утга нь хүснэгтэд байгаа тул дэлгэц уншигчид товч тайлбар хангалттай.
import { useState } from 'react';
import { axisScale, number } from './report-format';
import type { ReportChart } from './reports-api';

export function ReportCharts({ charts }: { charts: readonly ReportChart[] }) {
  if (charts.length === 0) {
    return (
      <p className="nm-muted units-page__msg">
        Харьцуулах өгөгдөл алга. График нь хэд хэдэн өдөр эсвэл машинтай тайланд гарна: «Хураангуй», «Өдрөөр», «Мото
        цаг», «Хурд хэтрэлт» хүснэгтийн аль нэгийг сонгоорой.
      </p>
    );
  }
  return (
    <div className="rep-charts">
      {charts.map((c) => (
        <figure key={c.key} className="rep-chart">
          <figcaption className="rep-chart__head">
            <span className="rep-chart__title">
              {c.title}, {c.unit}
            </span>
            {c.series.length > 1 && (
              <span className="rep-chart__legend">
                {c.series.map((s, i) => (
                  <span key={s}>
                    <i className={`rep-chart__swatch is-s${String(i + 1)}`} aria-hidden="true" />
                    {s}
                  </span>
                ))}
              </span>
            )}
          </figcaption>
          {c.kind === 'day' ? <DayChart chart={c} /> : <UnitChart chart={c} />}
        </figure>
      ))}
    </div>
  );
}

const totalsOf = (c: ReportChart): number[] => c.labels.map((_, k) => c.values.reduce((n, v) => n + (v[k] ?? 0), 0));
const digitsOf = (totals: readonly number[]): number => (totals.every((v) => Number.isInteger(v)) ? 0 : 1);

function Tip({ chart, at, total, digits }: { chart: ReportChart; at: number; total: number; digits: number }) {
  return (
    <span className="rep-tip" role="status">
      <strong>{chart.labels[at]}</strong>
      {chart.series.length > 1 &&
        chart.series.map((s, i) => (
          <span key={s} className="rep-tip__row">
            <i className={`rep-chart__swatch is-s${String(i + 1)}`} aria-hidden="true" />
            {s}
            <b>{number(chart.values[i]?.[at] ?? 0, digits)}</b>
          </span>
        ))}
      <span className="rep-tip__row">
        {chart.series.length > 1 ? 'Нийт' : chart.series[0]}
        <b>
          {number(total, digits)} {chart.unit}
        </b>
      </span>
    </span>
  );
}

function DayChart({ chart }: { chart: ReportChart }) {
  const [at, setAt] = useState<number | null>(null);
  const totals = totalsOf(chart);
  const digits = digitsOf(totals);
  const { step, top } = axisScale(Math.max(...totals), digits === 0);
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const n = chart.labels.length;
  const every = Math.ceil(n / 12);
  const best = totals.indexOf(Math.max(...totals));
  const label = `${chart.title}: ${String(n)} өдөр. Хамгийн их нь ${chart.labels[best] ?? ''}, ${number(totals[best] ?? 0, digits)} ${chart.unit}.`;
  return (
    <div className="rep-day" role="img" aria-label={label}>
      <div className="rep-day__axis" aria-hidden="true">
        {ticks.map((t) => (
          <span key={t} style={{ bottom: `${String((t / top) * 100)}%` }}>
            {number(t, step >= 1 ? 0 : step >= 0.1 ? 1 : 2)}
          </span>
        ))}
      </div>
      <div
        className="rep-day__plot"
        aria-hidden="true"
        onPointerLeave={() => {
          setAt(null);
        }}
      >
        {ticks.map((t) => (
          <i key={t} className="rep-day__line" style={{ bottom: `${String((t / top) * 100)}%` }} />
        ))}
        {chart.labels.map((l, k) => (
          <div
            key={l}
            className={`rep-day__slot${k === at ? ' is-on' : ''}`}
            onPointerEnter={() => {
              setAt(k);
            }}
            onPointerDown={() => {
              setAt(k);
            }}
          >
            <div className="rep-day__bar">
              {chart.values.map((v, i) => (
                <i
                  key={chart.series[i]}
                  className={`is-s${String(i + 1)}`}
                  style={{ height: `${String(((v[k] ?? 0) / top) * 100)}%` }}
                />
              ))}
            </div>
            {k % every === 0 && <span className="rep-day__label">{l.slice(5)}</span>}
          </div>
        ))}
        {at !== null && (
          <div
            className={`rep-day__tip${at < n / 2 ? '' : ' is-left'}`}
            style={
              at < n / 2 ? { left: `${String(((at + 1) / n) * 100)}%` } : { right: `${String((1 - at / n) * 100)}%` }
            }
          >
            <Tip chart={chart} at={at} total={totals[at] ?? 0} digits={digits} />
          </div>
        )}
      </div>
    </div>
  );
}

function UnitChart({ chart }: { chart: ReportChart }) {
  const totals = totalsOf(chart);
  const digits = digitsOf(totals);
  const max = Math.max(...totals);
  return (
    <>
      <ul className="rep-bars">
        {chart.labels.map((l, k) => {
          const parts = chart.series.map((s, i) => `${s}: ${number(chart.values[i]?.[k] ?? 0, digits)}`).join(', ');
          return (
            <li key={`${l}/${String(k)}`} title={`${l}. ${parts} ${chart.unit}`}>
              <span className="rep-bars__name">{l}</span>
              <span className="rep-bars__track">
                {chart.values.map((v, i) => (
                  <i
                    key={chart.series[i]}
                    className={`is-s${String(i + 1)}`}
                    style={{ flexBasis: `${String(((v[k] ?? 0) / max) * 100)}%` }}
                  />
                ))}
                <span className="rep-bars__value">{number(totals[k] ?? 0, digits)}</span>
              </span>
            </li>
          );
        })}
      </ul>
      {chart.more > 0 && <p className="nm-muted rep-chart__more">Өөр {number(chart.more, 0)} машин хүснэгтэд бий.</p>}
    </>
  );
}
