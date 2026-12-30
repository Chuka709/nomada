'use client';
// Цагийн шугамын доорх мэдрэгчийн мөр: параметр сонгох, график, курсорын мөчийн утга. Тоглуулагчийн grid-ийн
// гурван нүд болж ордог тул график нь дээрх цагийн шугамтай яг тэгш байрлана.
import { t } from '@/i18n/t';
import { useEffect, useMemo, useState } from 'react';
import { formatParam, loadParams, loadSeries, type SeriesPoint } from '@/messages/messages-api';
import { AuthRequiredError } from '@/units/load-states';
import { sensorChart, sensorLabel, sensorValue, sortSensors, valueAt } from './sensor-series';

const W = 1000;
const H = 40;
const KEY = 'nomada.track.sensor';
const stored = (): string => {
  try {
    return window.localStorage.getItem(KEY) ?? '';
  } catch {
    return '';
  }
};

type Series = { name: string } & ({ data: SeriesPoint[] } | { error: string });

export default function SensorLane({
  unitId,
  start,
  end,
  cursor,
  onAuthRequired,
}: {
  unitId: string;
  start: number;
  end: number;
  cursor: number;
  onAuthRequired: () => void;
}) {
  const [names, setNames] = useState<string[] | null>(null);
  const [picked, setPicked] = useState(stored);
  const [series, setSeries] = useState<Series | null>(null);
  // Өөр машинд сонгосон параметр энэ машинд байхгүй байж болно: сонголтыг мартахгүй, зөвхөн харуулахгүй.
  const name = names?.includes(picked) ? picked : '';

  useEffect(() => {
    const ctl = new AbortController();
    loadParams(unitId, { from: new Date(start), to: new Date(end + 1) }, { signal: ctl.signal }).then(
      (r) => {
        if (!ctl.signal.aborted) setNames(sortSensors(r.data.filter((p) => p.numeric).map((p) => p.name)));
      },
      (err: unknown) => {
        if (ctl.signal.aborted) return;
        if (err instanceof AuthRequiredError) onAuthRequired();
        // Зам, хурд хэвийн ажиллана — мэдрэгчийн мөр л харагдахгүй.
        else console.warn('Мэдрэгчийн нэрс ачаалагдсангүй:', err);
      },
    );
    return () => {
      ctl.abort();
    };
  }, [unitId, start, end, onAuthRequired]);

  useEffect(() => {
    if (!name) return;
    const ctl = new AbortController();
    loadSeries(unitId, { from: new Date(start), to: new Date(end + 1) }, name, { signal: ctl.signal }).then(
      (data) => {
        if (!ctl.signal.aborted) setSeries({ name, data });
      },
      (err: unknown) => {
        if (ctl.signal.aborted) return;
        if (err instanceof AuthRequiredError) onAuthRequired();
        else setSeries({ name, error: err instanceof Error ? err.message : t('Ачаалж чадсангүй') });
      },
    );
    return () => {
      ctl.abort();
    };
  }, [unitId, start, end, name, onAuthRequired]);

  const current = series?.name === name ? series : null;
  const data = current && 'data' in current ? current.data : null;
  const chart = useMemo(() => (data ? sensorChart(data, start, end, W, H) : null), [data, start, end]);
  if (!names || names.length === 0) return null;
  const now = data ? valueAt(data, cursor) : null;
  const x = ((cursor - start) / Math.max(1, end - start)) * W;

  return (
    <>
      <select
        className="nm-select track__sensor"
        aria-label={t('Мэдрэгч')}
        value={name}
        onChange={(e) => {
          const v = e.target.value;
          setPicked(v);
          try {
            window.localStorage.setItem(KEY, v);
          } catch {
            // Хадгалах боломжгүй хөтөч: сонголт энэ удаад л үйлчилнэ.
          }
        }}
      >
        <option value="">{t('Мэдрэгч…')}</option>
        {names.map((n) => (
          <option key={n} value={n} title={n}>
            {sensorLabel(n)}
          </option>
        ))}
      </select>
      {name && (
        <>
          <div className="track__lane">
            {chart?.line ? (
              <svg
                viewBox={`0 0 ${String(W)} ${String(H)}`}
                preserveAspectRatio="none"
                role="img"
                aria-label={`${sensorLabel(name)}: ${sensorValue(name, chart.min)} – ${sensorValue(name, chart.max)}`}
              >
                <path className="track__lane-band" d={chart.band} />
                <path className="track__lane-line" d={chart.line} />
                <path className="track__lane-cursor" d={`M${x.toFixed(1)} 0 V${String(H)}`} />
              </svg>
            ) : (
              <span className="track__lane-note" role="status">
                {current && 'error' in current
                  ? current.error
                  : data
                    ? t('Энэ хугацаанд утга алга')
                    : t('Ачаалж байна…')}
              </span>
            )}
          </div>
          <span className="track__now nm-num">
            {now === null ? '—' : sensorValue(name, now)}
            {chart && chart.max > chart.min && (
              <small title={t('Хугацааны бага – их утга')}>
                {formatParam(chart.min)} – {formatParam(chart.max)}
              </small>
            )}
          </span>
        </>
      )}
    </>
  );
}
