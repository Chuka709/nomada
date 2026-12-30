'use client';

// Тайлангийн график. Утгыг сервер хүснэгтийн мөрөөс тооцсон (PDF-д мөн адил). HTML багана: өргөнийг хэмжих, график сан
// хэрэггүй. Нарийн утга нь хүснэгтэд байгаа тул дэлгэц уншигчид товч тайлбар хангалттай.
import { t as tr } from '@/i18n/t';
import { useState } from 'react';
import { scale } from '@/sensors/chart-scale';
import { axisScale, number, sensorValue } from './report-format';
import type { ReportChart, ReportSensorChart } from './reports-api';

export function ReportCharts({
  charts,
  sensors,
  more,
}: {
  charts: readonly ReportChart[];
  sensors: readonly ReportSensorChart[];
  /** Багтаагүй мэдрэгчийн график. */
  more: number;
}) {
  if (charts.length === 0 && sensors.length === 0) {
    return (
      <p className="nm-muted units-page__msg">
        {tr(
          'Харьцуулах өгөгдөл алга. График нь хэд хэдэн өдөр эсвэл машинтай тайланд гарна: «Хураангуй», «Өдрөөр», «Мото цаг», «Хурд хэтрэлт», «Мэдрэгч» хүснэгтийн аль нэгийг сонгоорой.',
        )}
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
      {sensors.map((c, i) => (
        <figure key={`${c.unit}/${c.sensor}/${String(i)}`} className="rep-chart">
          <figcaption className="rep-chart__head">
            <span className="rep-chart__title">
              {c.unit} · {c.sensor}
              {c.measure && `, ${c.measure}`}
            </span>
            <span className="rep-chart__legend">
              <span>
                <i className="rep-chart__swatch rep-range__key" aria-hidden="true" />
                {tr('Бага–их')}
              </span>
              <span>
                <i className="rep-chart__swatch rep-range__key is-avg" aria-hidden="true" />
                {tr('Дундаж')}
              </span>
            </span>
          </figcaption>
          <SensorChart chart={c} />
        </figure>
      ))}
      {more > 0 && (
        <p className="nm-muted rep-charts__more">
          {tr(
            'Өөр {0} мэдрэгчийн график багтсангүй, утгууд нь «Мэдрэгч» хүснэгтэд бий. Цөөн машин сонговол бүгд гарна.',
            number(more, 0),
          )}
        </p>
      )}
    </div>
  );
}

const totalsOf = (c: ReportChart): number[] => c.labels.map((_, k) => c.values.reduce((n, v) => n + (v[k] ?? 0), 0));
const digitsOf = (totals: readonly number[]): number => (totals.every((v) => Number.isInteger(v)) ? 0 : 1);

function Tip({ chart, at, total, digits }: { chart: ReportChart; at: number; total: number; digits: number }) {
  return (
    <span className="rep-tip">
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
        {chart.series.length > 1 ? tr('Нийт') : chart.series[0]}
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
  const every = Math.ceil(n / 8);
  const best = totals.indexOf(Math.max(...totals));
  const label = tr(
    '{0}: {1} өдөр. Хамгийн их нь {2}, {3} {4}.',
    chart.title,
    String(n),
    chart.labels[best] ?? '',
    number(totals[best] ?? 0, digits),
    chart.unit,
  );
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

/** Өдрийн бага–их зурвас, дундаж нь зураас. Тэнхлэг 0-ээс эхлэхгүй: 27–28 В-ийн хэлбэлзэл харагдана. */
function SensorChart({ chart: c }: { chart: ReportSensorChart }) {
  const [at, setAt] = useState<number | null>(null);
  const days = c.labels.map((_, k) => {
    const [min, max, avg] = [c.min[k] ?? null, c.max[k] ?? null, c.avg[k] ?? null];
    return min === null || max === null || avg === null ? null : { min, max, avg };
  });
  const known = days.filter((d) => d !== null);
  const [min, max] = [Math.min(...known.map((d) => d.min)), Math.max(...known.map((d) => d.max))];
  const { lo, hi, ticks } = scale(min, max);
  const pct = (v: number): string => `${String((v / (hi - lo)) * 100)}%`;
  const n = c.labels.length;
  const every = Math.ceil(n / 8);
  const unit = c.measure && ` ${c.measure}`;
  const day = at === null ? null : days[at];
  return (
    <div
      className="rep-day"
      role="img"
      aria-label={tr(
        '{0}, {1}: {2} өдөр, бага {3}{4}, их {5}{6}.',
        c.unit,
        c.sensor,
        String(n),
        sensorValue(min),
        unit,
        sensorValue(max),
        unit,
      )}
    >
      <div className="rep-day__axis" aria-hidden="true">
        {ticks.map((t) => (
          <span key={t} style={{ bottom: pct(t - lo) }}>
            {sensorValue(t)}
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
          <i key={t} className="rep-day__line" style={{ bottom: pct(t - lo) }} />
        ))}
        {days.map((d, k) => (
          <div
            key={c.labels[k]}
            className={`rep-day__slot${k === at ? ' is-on' : ''}`}
            onPointerEnter={() => {
              setAt(k);
            }}
            onPointerDown={() => {
              setAt(k);
            }}
          >
            {d && (
              <>
                <i className="rep-range" style={{ bottom: pct(d.min - lo), height: pct(d.max - d.min) }} />
                <i className="rep-range is-avg" style={{ bottom: pct(d.avg - lo) }} />
              </>
            )}
            {k % every === 0 && <span className="rep-day__label">{c.labels[k]?.slice(5)}</span>}
          </div>
        ))}
        {at !== null && (
          <div
            className={`rep-day__tip${at < n / 2 ? '' : ' is-left'}`}
            style={
              at < n / 2 ? { left: `${String(((at + 1) / n) * 100)}%` } : { right: `${String((1 - at / n) * 100)}%` }
            }
          >
            <span className="rep-tip">
              <strong>{c.labels[at]}</strong>
              {day ? (
                (
                  [
                    [tr('Их'), day.max],
                    [tr('Дундаж'), day.avg],
                    [tr('Бага'), day.min],
                  ] as const
                ).map(([name, v]) => (
                  <span key={name} className="rep-tip__row">
                    {name}
                    <b>
                      {sensorValue(v)}
                      {unit}
                    </b>
                  </span>
                ))
              ) : (
                <span>{tr('Утга ирээгүй')}</span>
              )}
            </span>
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
      {chart.more > 0 && (
        <p className="nm-muted rep-chart__more">{tr('Өөр {0} машин хүснэгтэд бий.', number(chart.more, 0))}</p>
      )}
    </>
  );
}
