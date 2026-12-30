'use client';
// Мэдрэгчийн хоёр график: бодит түүх (бага–их хэлбэлзэл, сүүлийн утга) ба тохируулгын муруй.
import { t as tr } from '@/i18n/t';
import { type PointerEvent, useMemo, useState } from 'react';
import { dateTime } from '@/reports/report-format';
import { nearest, paths, type Pt, scale } from './chart-scale';
import type { SensorKind } from './sensor-api';
import { valueText } from './sensor-form';

const W = 1000;
const H = 200;
const pct = (v: number): string => `${String(v * 100)}%`;

export function HistoryChart({
  data,
  from,
  to,
  tz,
  kind,
  unit,
}: {
  data: readonly Pt[];
  from: number;
  to: number;
  tz: string;
  kind: SensorKind;
  unit: string;
}) {
  const [at, setAt] = useState<Pt | null>(null);
  const span = Math.max(1, to - from);
  const view = useMemo(() => {
    const lo = data.reduce((m, p) => Math.min(m, p.min), Infinity);
    const hi = data.reduce((m, p) => Math.max(m, p.max), -Infinity);
    const s = kind === 'digital' && lo >= 0 && hi <= 1 ? { lo: 0, hi: 1, ticks: [0, 1] } : scale(lo, hi);
    const p = paths(
      data,
      (t) => ((t - from) / span) * W,
      (v) => H - ((v - s.lo) / (s.hi - s.lo)) * H,
      Math.max(2 * 3_600_000, span / 40),
    );
    return { ...s, ...p, min: lo, max: hi };
  }, [data, from, span, kind]);
  const text = (v: number): string => valueText(v, { kind, unit });
  // Өдрийн зааг: `tz`-ийн цагаар.
  const days = useMemo(() => {
    const out: { t: number; label: string }[] = [];
    let day = dateTime(from, tz).slice(0, 10);
    for (let t = from + 1_800_000; t < to; t += 1_800_000) {
      const d = dateTime(t, tz).slice(0, 10);
      if (d !== day) out.push({ t: t - (t % 1_800_000), label: d.slice(5) });
      day = d;
    }
    const every = Math.ceil(out.length / 8);
    // Баруун ирмэгт багтахгүй бичвэр гаргахгүй.
    return out.filter((d, i) => i % every === 0 && (to - d.t) / (to - from) > 0.07);
  }, [from, to, tz]);
  const move = (e: PointerEvent<HTMLDivElement>): void => {
    const r = e.currentTarget.getBoundingClientRect();
    setAt(nearest(data, from + ((e.clientX - r.left) / r.width) * span));
  };
  const left = at ? (at.t - from) / span : 0;
  return (
    <div
      className="sn-chart"
      role="img"
      aria-label={tr('Бага {0}, их {1}, сүүлд {2}', text(view.min), text(view.max), text(data.at(-1)?.last ?? 0))}
    >
      <div className="sn-chart__axis" aria-hidden="true">
        {view.ticks.map((t) => (
          <span key={t} style={{ bottom: pct((t - view.lo) / (view.hi - view.lo)) }}>
            {valueText(t, { kind, unit: '' })}
          </span>
        ))}
      </div>
      <div
        className="sn-chart__plot"
        aria-hidden="true"
        onPointerMove={move}
        onPointerDown={move}
        onPointerLeave={() => {
          setAt(null);
        }}
      >
        {view.ticks.map((t) => (
          <i key={t} className="sn-chart__grid" style={{ bottom: pct((t - view.lo) / (view.hi - view.lo)) }} />
        ))}
        <svg viewBox={`0 0 ${String(W)} ${String(H)}`} preserveAspectRatio="none">
          <path className="sn-chart__band" d={view.band} />
          <path className="sn-chart__line" d={view.line} />
        </svg>
        {days.map((d, i) => (
          <span
            key={d.t}
            className={i % 2 ? 'sn-chart__day is-odd' : 'sn-chart__day'}
            style={{ left: pct((d.t - from) / span) }}
          >
            {d.label}
          </span>
        ))}
        {at && (
          <>
            <i className="sn-chart__cross" style={{ left: pct(left) }} />
            <div className="sn-chart__tip" style={left < 0.5 ? { left: pct(left) } : { right: pct(1 - left) }}>
              <b>{text(at.last)}</b>
              {at.max > at.min && (
                <span>
                  {text(at.min)} – {text(at.max)}
                </span>
              )}
              <span>{dateTime(at.t, tz).slice(0, 16)}</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** Тохируулгын муруй: буруу бичсэн цэг хазгайгаараа шууд харагдана. */
export function CurveChart({ table, unit }: { table: readonly { x: number; y: number }[]; unit: string }) {
  const [lo, hi] = [table[0]?.x ?? 0, table.at(-1)?.x ?? 1];
  const xs = { lo, hi, ticks: scale(lo, hi).ticks.filter((t) => t >= lo && t <= hi) };
  const ys = scale(Math.min(...table.map((p) => p.y)), Math.max(...table.map((p) => p.y)));
  const [px, py] = [
    (v: number): number => (v - xs.lo) / (xs.hi - xs.lo),
    (v: number): number => (v - ys.lo) / (ys.hi - ys.lo),
  ];
  const text = (v: number): string => valueText(v, { kind: 'custom', unit: '' });
  return (
    <figure className="sn-curve">
      <figcaption>
        {tr('Бодит утга{0}', unit && `, ${unit}`)} <span className="nm-muted">{tr('мэдрэгчийн утгаас хамаарч')}</span>
      </figcaption>
      <div className="sn-chart" role="img" aria-label={tr('Тохируулгын муруй, {0} цэг', String(table.length))}>
        <div className="sn-chart__axis" aria-hidden="true">
          {ys.ticks.map((t) => (
            <span key={t} style={{ bottom: pct(py(t)) }}>
              {text(t)}
            </span>
          ))}
        </div>
        <div className="sn-chart__plot" aria-hidden="true">
          {ys.ticks.map((t) => (
            <i key={t} className="sn-chart__grid" style={{ bottom: pct(py(t)) }} />
          ))}
          <svg viewBox={`0 0 ${String(W)} ${String(H)}`} preserveAspectRatio="none">
            <polyline
              className="sn-chart__line"
              points={table.map((p) => `${(px(p.x) * W).toFixed(1)},${(H - py(p.y) * H).toFixed(1)}`).join(' ')}
            />
          </svg>
          {table.map((p) => (
            <i
              key={p.x}
              className="sn-curve__dot"
              title={`${text(p.x)} → ${valueText(p.y, { kind: 'custom', unit })}`}
              style={{ left: pct(px(p.x)), bottom: pct(py(p.y)) }}
            />
          ))}
          {xs.ticks.map((t) => (
            <span key={t} className="sn-chart__day is-mid" style={{ left: pct(px(t)) }}>
              {text(t)}
            </span>
          ))}
        </div>
      </div>
    </figure>
  );
}
