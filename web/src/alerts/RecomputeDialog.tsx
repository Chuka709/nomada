'use client';

// Дүрмийг өнгөрсөн хугацаанд дахин тооцох цонх (M02). Хаасан ч ар талд үргэлжилнэ, дахин нээхэд явцаа харуулна.
import { t as tr } from '@/i18n/t';
import { useCallback, useEffect, useId, useState } from 'react';
import { dateTime, userZone } from '@/ui/zone';
import { useModal } from '@/ui/use-modal';
import {
  cancelRecompute,
  isActive,
  lastRecompute,
  outcome,
  type Recompute,
  RECOMPUTE_DAYS,
  startRecompute,
} from './recompute-api';
import type { AlertRule } from './rules-api';

const POLL_MS = 1500;

export function RecomputeDialog({
  rule,
  onClose,
  onError,
}: {
  rule: AlertRule;
  onClose: () => void;
  onError: (err: unknown) => string;
}) {
  const [close] = useState(() => onClose);
  const ref = useModal(close);
  const titleId = useId();
  const [days, setDays] = useState<number>(7);
  /** undefined: ачаалж байна. */
  const [run, setRun] = useState<Recompute | null | undefined>(undefined);
  /** Энэ цонхонд явсан тооцооны дүн; өмнөх удаагийнх бол товч мөрөөр л. */
  const [mine, setMine] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = run ? isActive(run) : false;

  const load = useCallback(
    () =>
      lastRecompute(rule.id).then(
        (r) => {
          setRun(r);
          setError(null);
          if (r && isActive(r)) setMine(true);
        },
        (err: unknown) => {
          setRun((x) => x ?? null);
          setError(onError(err));
        },
      ),
    [rule.id, onError],
  );
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => void load(), POLL_MS);
    return () => {
      clearInterval(t);
    };
  }, [active, load]);

  const act = (work: Promise<unknown>) => {
    setBusy(true);
    setError(null);
    work
      .then(
        () => load(),
        (err: unknown) => {
          setError(onError(err));
        },
      )
      .finally(() => {
        setBusy(false);
      });
  };
  const result = run && !active ? outcome(run) : null;
  const minute = (iso: string): string => dateTime(Date.parse(iso), userZone()).slice(0, 16);
  const span = (r: Recompute): string => `${minute(r.from)} – ${minute(r.to)}`;

  return (
    <dialog ref={ref} className="nm-dialog uf-dialog" aria-labelledby={titleId}>
      <div className="nm-dialog__body ar-recompute">
        <h2 className="nm-dialog__title" id={titleId}>
          {tr('Өнгөрсөн хугацаанд дахин тооцох')}
        </h2>
        <p className="nm-muted">«{rule.name}»</p>
        <div aria-live="polite">
          {run === undefined && <p className="nm-muted">{tr('Ачаалж байна…')}</p>}
          {run && active && (
            <>
              <p className="nm-strong">
                {run.status === 'queued' || run.units_total === 0
                  ? tr('Дараалалд хүлээж байна…')
                  : tr('{0} машинаас {1} тооцсон', String(run.units_total), String(run.units_done))}
              </p>
              <progress
                aria-label={tr('Явц')}
                max={Math.max(1, run.units_total)}
                value={run.units_total > 0 ? run.units_done : undefined}
              />
              <p className="nm-muted">{tr('Цонхыг хааж болно, тооцоо үргэлжилнэ.')}</p>
            </>
          )}
          {run && result && mine && (
            <div className={`ar-recompute__result${result.bad ? ' is-bad' : ''}`}>
              <p className="nm-strong">{result.title}</p>
              <p>{result.text}</p>
              <p className="nm-muted nm-num">{span(run)}</p>
            </div>
          )}
        </div>
        {run !== undefined && !active && !mine && (
          <>
            <div className="nm-field">
              <span className="nm-field__label">{tr('Хэдэн хоногийн түүхийг')}</span>
              <div className="nm-segmented" role="group" aria-label={tr('Хэдэн хоногийн түүхийг')}>
                {RECOMPUTE_DAYS.map((d) => (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={days === d}
                    onClick={() => {
                      setDays(d);
                    }}
                  >
                    {tr('{0} хоног', d)}
                  </button>
                ))}
              </div>
            </div>
            <ul className="ar-recompute__notes">
              <li>{tr('Дүрэмд таарахаа больсон анхааруулга жагсаалт, тайлангаас хасагдана')}</li>
              <li>{tr('Хүлээн авсан, хариуцуулсан, тайлбартай анхааруулга хэвээр үлдэнэ')}</li>
              <li>{tr('Хэнд ч мэдэгдэл явахгүй')}</li>
            </ul>
            {run && result && <p className="nm-muted">{tr('Өмнөх удаа ({0}): {1}', span(run), result.text)}</p>}
          </>
        )}
        {error && (
          <p className="uf-dialog__error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="nm-dialog__footer">
        {active ? (
          <button
            type="button"
            className="nm-btn nm-btn--secondary"
            disabled={busy}
            onClick={() => {
              act(cancelRecompute(rule.id));
            }}
          >
            {tr('Зогсоох')}
          </button>
        ) : (
          mine && (
            <button
              type="button"
              className="nm-btn nm-btn--secondary"
              onClick={() => {
                setMine(false);
              }}
            >
              {tr('Дахин тооцох')}
            </button>
          )
        )}
        <button
          type="button"
          className={`nm-btn ${active || mine ? 'nm-btn--primary' : 'nm-btn--secondary'}`}
          onClick={onClose}
        >
          {active || mine ? tr('Хаах') : tr('Болих')}
        </button>
        {!active && !mine && (
          <button
            type="button"
            className="nm-btn nm-btn--primary"
            disabled={busy || run === undefined}
            onClick={() => {
              act(
                startRecompute(rule, days).then((r) => {
                  setRun(r);
                  setMine(true);
                }),
              );
            }}
          >
            {busy ? tr('Эхлүүлж байна…') : tr('Дахин тооцох')}
          </button>
        )}
      </div>
    </dialog>
  );
}
