'use client';

// Нэг тайлан: явц, алдаа, эсвэл хүснэгтүүд ба файл татах.
import { t as tr } from '@/i18n/t';
import { useEffect, useRef, useState } from 'react';
import { ReportCharts } from './ReportCharts';
import ReportMap, { type Focus } from './ReportMap';
import { inMiles, speedText } from '@/ui/units';
import { zoneLabel } from '@/ui/zone';
import { runName } from './goals';
import {
  cellText,
  dateTime,
  errorText,
  isNumeric,
  isOpen,
  number,
  period,
  pointOf,
  scopeText,
  sensorValue,
} from './report-format';
import { downloadFile, getPage, type ReportPage, type ReportRun, type ReportTable } from './reports-api';

type View = 'table' | 'chart' | 'map';
const VIEWS: { key: View; label: string }[] = [
  { key: 'table', label: tr('Хүснэгт') },
  { key: 'chart', label: tr('График') },
  { key: 'map', label: tr('Газрын зураг') },
];

export function ReportResult({
  run,
  onCancel,
  onAgain,
  onRepeat,
  onError,
}: {
  run: ReportRun;
  onCancel: () => void;
  /** Маягтыг энэ тайлангийн сонголтоор нээнэ. */
  onAgain: () => void;
  /** Ижил өдрүүдээр шууд. */
  onRepeat: () => Promise<void>;
  onError: (err: unknown) => string;
}) {
  const tables = run.result?.tables ?? [];
  const [key, setKey] = useState<string | null>(null);
  const table = tables.find((t) => t.key === key) ?? tables[0];
  const [view, setView] = useState<View>('table');
  const [focus, setFocus] = useState<Focus | null>(null);
  const [busy, setBusy] = useState<'xlsx' | 'pdf' | 'csv' | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [repeating, setRepeating] = useState(false);
  const made = run.result?.measures?.distance;
  const otherUnit =
    made !== undefined && (made === 'mi') !== inMiles() ? (made === 'mi' ? tr('миль') : tr('км')) : null;

  const download = async (format: 'xlsx' | 'pdf' | 'csv'): Promise<void> => {
    if (!table || busy) return;
    setBusy(format);
    setFileError(null);
    try {
      const url = URL.createObjectURL(await downloadFile(run.id, format, table.key));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${format === 'csv' ? table.title : runName(run)} ${period(run)}.${format}`;
      a.click();
      setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 60_000);
    } catch (err) {
      setFileError(onError(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="rep-run" aria-labelledby="rep-title">
      <header className="nm-pagehead rep-run__head">
        <div>
          <h1 id="rep-title">{runName(run)}</h1>
          <p className="nm-muted rep-run__meta">
            {tr(
              '{0} · {1} · {2} машин · {3}{4}',
              period(run),
              scopeText(run.scope_label),
              number(run.units_total, 0),
              zoneLabel(run.timezone, Date.parse(run.created_at)),
              run.schedule_name !== null && tr(' · «{0}» хуваариар', run.schedule_name),
            )}
          </p>
        </div>
        {!isOpen(run) && (
          <div className="units-page__actions">
            <button type="button" className="nm-btn nm-btn--secondary" onClick={onAgain}>
              {tr('Дахин гаргах')}
            </button>
            {table && (
              <>
                <button
                  type="button"
                  className="nm-btn nm-btn--secondary"
                  disabled={busy !== null}
                  title={tr('Зөвхөн «{0}» хүснэгт', table.title)}
                  onClick={() => void download('csv')}
                >
                  {busy === 'csv' ? tr('Татаж байна…') : 'CSV'}
                </button>
                {run.result?.pdf && (
                  <button
                    type="button"
                    className="nm-btn nm-btn--secondary"
                    disabled={busy !== null}
                    title={tr('Хэвлэх хувилбар: график, хүснэгт')}
                    onClick={() => void download('pdf')}
                  >
                    {busy === 'pdf' ? tr('Татаж байна…') : 'PDF'}
                  </button>
                )}
                <button
                  type="button"
                  className="nm-btn nm-btn--primary"
                  disabled={busy !== null}
                  title={tr('Бүх хүснэгт нэг файлд')}
                  onClick={() => void download('xlsx')}
                >
                  {busy === 'xlsx' ? tr('Татаж байна…') : tr('Excel татах')}
                </button>
              </>
            )}
          </div>
        )}
      </header>

      {fileError && (
        <div className="nm-notice nm-notice--danger rep-run__notice" role="alert">
          <div>{fileError}</div>
        </div>
      )}

      {otherUnit && (
        <div className="nm-notice nm-notice--info rep-run__notice" role="status">
          <div>
            {tr('Энэ тайлан {0} нэгжээр гарсан. Гарсны дараа хэмжих нэгжээ сольсон байна.', otherUnit)}{' '}
            <button
              type="button"
              className="nm-btn nm-btn--ghost nm-btn--sm"
              disabled={repeating}
              onClick={() => {
                setRepeating(true);
                void onRepeat().finally(() => {
                  setRepeating(false);
                });
              }}
            >
              {tr('Одоогийн нэгжээр дахин гаргах')}
            </button>
          </div>
        </div>
      )}

      {run.result && table ? (
        <>
          <div className="rep-run__views" role="group" aria-label={tr('Харагдац')}>
            {VIEWS.filter((v) => v.key !== 'map' || run.result?.map).map((v) => (
              <button
                key={v.key}
                type="button"
                aria-pressed={view === v.key}
                onClick={() => {
                  setView(v.key);
                  setFocus(null);
                }}
              >
                {v.label}
              </button>
            ))}
          </div>
          {view === 'chart' && (
            <ReportCharts
              charts={run.result.charts}
              sensors={run.result.sensor_charts}
              more={run.result.sensor_charts_more}
            />
          )}
          {view === 'map' && <ReportMap run={run} focus={focus} onError={onError} />}
          {view === 'table' && (
            <>
              <div className="rep-run__bar">
                <div className="nm-segmented" role="group" aria-label={tr('Хүснэгт')}>
                  {tables.map((t) => (
                    <button
                      key={t.key}
                      type="button"
                      aria-pressed={t === table}
                      onClick={() => {
                        setKey(t.key);
                      }}
                    >
                      {t.title} <span className="rep-run__count">{number(t.rows, 0)}</span>
                    </button>
                  ))}
                </div>
                <Remarks run={run} />
              </div>
              <TableView
                key={`${run.id}/${table.key}`}
                run={run}
                table={table}
                onError={onError}
                onPoint={
                  run.result.map
                    ? (p) => {
                        setFocus(p);
                        setView('map');
                      }
                    : null
                }
              />
            </>
          )}
        </>
      ) : (
        <Waiting run={run} onCancel={onCancel} />
      )}
    </section>
  );
}

/** Дүнг буруу ойлгуулахгүйн тулд: дутуу машин, холбоогүй гүйлт. */
function Remarks({ run }: { run: ReportRun }) {
  const r = run.result;
  if (!r) return null;
  const { idle_fuel_lph: lph, fuel_price: price } = run.order;
  const silent = r.tables
    .map((t) => {
      const i = t.columns.findIndex((c) => c.key === 'silent_km');
      const v = t.total?.[i];
      // Нэгж нь тайлан гаргах үеийнх: одоогийн сонголтоос өөр байж болно.
      return { km: typeof v === 'number' ? v : 0, unit: t.columns[i]?.label.split(', ').at(-1) ?? '' };
    })
    .reduce((a, b) => (b.km > a.km ? b : a), { km: 0, unit: '' });
  const parts = [
    ...(r.previous ? [tr('Өмнөх үе: {0}', period(r.previous))] : []),
    ...(r.units_without_data > 0 ? [tr('{0} машин мэдээлэлгүй', number(r.units_without_data, 0))] : []),
    ...(lph
      ? [
          price
            ? tr(
                'Сул зогсолтын зардлыг цагт {0} л, литр нь {1} ₮ гэж ойролцоо тооцсон',
                sensorValue(lph),
                sensorValue(price),
              )
            : tr('Сул зогсолтын түлшийг цагт {0} л гэж ойролцоо тооцсон', sensorValue(lph)),
        ]
      : []),
    ...(run.tables.includes('driver_score')
      ? [
          tr(
            'Оноо: 100-гаас {0}-ээс хэтэрсэн хугацааны 1% бүрд 1 ({1}-ээс дээш бол 3), 100 км дахь огцом үйлдэл бүрд 5 хассан',
            speedText(run.order.speed_limit_kmh),
            speedText(run.order.speed_limit_kmh + 20),
          ),
        ]
      : []),
    ...(r.units_hidden > 0 ? [tr('{0} машины эрх хасагдсан тул ороогүй', number(r.units_hidden, 0))] : []),
  ];
  return (
    <p className="nm-muted rep-run__remarks">
      {parts.join(' · ')}
      {silent.km > 0 && (
        <span
          title={tr(
            'Мэдээлэл 5 минутаас удаан тасарсан үед туулсан шулуун зай. Гүйлтэд орсон, бодит зам үүнээс урт байж болно.',
          )}
        >
          {tr('{0}{1} {2} холбоогүй үед туулсан', parts.length > 0 && ' · ', number(silent.km, 0), silent.unit)}
        </span>
      )}
    </p>
  );
}

function Waiting({ run, onCancel }: { run: ReportRun; onCancel: () => void }) {
  if (run.status === 'queued' || run.status === 'running') {
    return (
      <div className="rep-wait" role="status">
        <p className="rep-wait__title">{run.status === 'queued' ? tr('Дараалалд хүлээж байна') : tr('Тооцож байна')}</p>
        <progress className="rep-wait__bar" max={run.units_total} value={run.units_done} aria-label={tr('Явц')} />
        <p className="nm-muted">
          {tr(
            '{0} / {1} машин. Хуудсаа хааж болно, тайлан хадгалагдана.',
            number(run.units_done, 0),
            number(run.units_total, 0),
          )}
        </p>
        <button type="button" className="nm-btn nm-btn--secondary" onClick={onCancel}>
          {tr('Цуцлах#үйлдэл')}
        </button>
      </div>
    );
  }
  return (
    <div className="rep-wait">
      <p className="rep-wait__title">{run.status === 'cancelled' ? tr('Тайланг цуцалсан') : tr('Тайлан гарсангүй')}</p>
      {run.status === 'failed' && <p className="nm-muted">{errorText(run.error)}</p>}
    </div>
  );
}

function TableView({
  run,
  table,
  onError,
  onPoint,
}: {
  run: ReportRun;
  table: ReportTable;
  onError: (err: unknown) => string;
  /** null — газрын зураггүй тайлан. */
  onPoint: ((p: Focus) => void) | null;
}) {
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [shown, setShown] = useState<ReportPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    getPage(run.id, table.key, page).then(
      (p) => {
        if (cancelled) return;
        setShown(p);
        setError(null);
        box.current?.scrollTo({ top: 0 });
      },
      (err: unknown) => {
        if (!cancelled) setError(onError(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [run.id, table.key, page, attempt, onError]);

  if (error) {
    return (
      <div className="nm-notice nm-notice--danger rep-run__notice" role="alert">
        <div>
          <div className="nm-notice__title">{tr('Хүснэгтийг ачаалж чадсангүй')}</div>
          {error}{' '}
          <button
            type="button"
            className="nm-btn nm-btn--ghost nm-btn--sm"
            onClick={() => {
              setError(null);
              setAttempt((n) => n + 1);
            }}
          >
            {tr('Дахин оролдох')}
          </button>
        </div>
      </div>
    );
  }
  if (table.rows === 0) return <p className="nm-muted units-page__msg">{tr('Энэ хугацаанд бичлэг алга.')}</p>;
  const cls = (type: string): string | undefined => (isNumeric(type) ? 'is-num nm-num' : undefined);
  const pages = Math.max(1, shown?.pages ?? 1);
  return (
    <>
      <div className="units-page__table rep-table" ref={box} aria-busy={!shown || shown.page !== page}>
        <table className="nm-table" aria-label={table.title}>
          <thead>
            <tr>
              {table.columns.map((c) => (
                <th key={c.key} scope="col" className={cls(c.type)}>
                  {c.label.replaceAll('/', '/\u2060')}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown?.data.map((row, i) => (
              <tr key={i}>
                {table.columns.map((c, k) => (
                  <td key={c.key} className={cls(c.type)}>
                    <PointCell
                      at={c.type === 'point' ? pointOf(row[k] ?? null) : null}
                      name={String(row[0] ?? '')}
                      text={cellText(row[k] ?? null, c, run.timezone)}
                      onPoint={onPoint}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          {table.total && (
            <tfoot>
              <tr>
                {table.columns.map((c, k) => (
                  <td key={c.key} className={cls(c.type)}>
                    {table.total?.[k] == null ? '' : cellText(table.total[k], c, run.timezone)}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      <footer className="units-page__foot">
        <span className="nm-muted">
          {tr(
            '{0} мөр · {1} хүртэл хадгалагдана',
            number(table.rows, 0),
            dateTime(Date.parse(run.expires_at), run.timezone).slice(0, 10),
          )}
        </span>
        {pages > 1 && (
          <span className="units-page__pager">
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm"
              disabled={page <= 1}
              onClick={() => {
                setPage(page - 1);
              }}
            >
              {tr('Өмнөх')}
            </button>
            <span className="rep-run__page">
              {page} / {pages}
            </span>
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm"
              disabled={page >= pages}
              onClick={() => {
                setPage(page + 1);
              }}
            >
              {tr('Дараах')}
            </button>
          </span>
        )}
      </footer>
    </>
  );
}

function PointCell({
  at,
  name,
  text,
  onPoint,
}: {
  at: [number, number] | null;
  name: string;
  text: string;
  onPoint: ((p: Focus) => void) | null;
}) {
  if (!at || !onPoint) return text;
  return (
    <button
      type="button"
      className="rep-point"
      title={tr('Газрын зураг дээр харах')}
      onClick={() => {
        onPoint({ at, name });
      }}
    >
      {text}
    </button>
  );
}
