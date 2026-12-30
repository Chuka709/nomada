'use client';
// Excel/CSV импорт: файлыг хөтөч дээр уншиж, серверээр шалгуулж, мөр бүрийн дүнг харуулсны дараа л бүртгэнэ.
import { t } from '@/i18n/t';
import { useId, useState } from 'react';
import { BatchRejected } from '@/geofences/geofence-api';
import { chunks } from '@/geofences/import-file';
import { checkRows, sentence } from '@/ui/check-rows';
import { type ImportRow, toOrders } from './import-rows';
import { type RowResult, sendOrders } from './orders-api';
import type { PlaceIndex } from './place-match';
import { readSheet, SheetError } from './sheet';

type Checked = ImportRow & { result: RowResult | null };
interface State {
  file: string;
  rows: Checked[];
  ignored: string[];
}
const RESULT: Record<RowResult, string> = {
  created: t('Шинэ#захиалга'),
  updated: t('Шинэчлэгдэнэ'),
  unchanged: t('Өөрчлөлтгүй'),
};
const VISIBLE = 300;

export default function ImportOrders({
  places,
  placesFailed,
  tz,
  onImported,
  onClose,
  onError,
}: {
  places: PlaceIndex;
  placesFailed: boolean;
  tz: string;
  onImported: () => void;
  onClose: () => void;
  onError: (err: unknown) => string;
}) {
  const id = useId();
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [work, setWork] = useState<string | null>(null);
  const [done, setDone] = useState<{ created: number; updated: number; stopped: string | null; left: number } | null>(
    null,
  );

  const read = async (f: File): Promise<void> => {
    setState(null);
    setError(null);
    setWork(t('Уншиж байна…'));
    try {
      const parsed = toOrders(await readSheet(f), places, tz);
      const total = parsed.rows.length;
      const rows = await checkRows(
        parsed.rows,
        (items) => sendOrders(items, true),
        (n) => {
          setWork(t('Шалгаж байна… {0}/{1}', String(n), String(total)));
        },
      );
      setState({ file: f.name, rows, ignored: parsed.ignored });
    } catch (err) {
      setError(err instanceof SheetError ? err.message : onError(err));
    } finally {
      setWork(null);
    }
  };

  const ready = state?.rows.filter((r) => r.body && r.result !== 'unchanged') ?? [];
  const bad = state?.rows.filter((r) => !r.body) ?? [];
  const count = (r: RowResult): number => state?.rows.filter((x) => x.result === r).length ?? 0;
  const unmarked = ready.filter((r) => !r.located).length;
  const noCode = ready.filter((r) => !r.body?.external_id).length;

  const submit = async (): Promise<void> => {
    const bodies = ready.map((r) => r.body ?? {});
    const sum = { created: 0, updated: 0, stopped: null as string | null, left: 0 };
    let sent = 0;
    setWork(`0/${String(bodies.length)}…`);
    try {
      for (const chunk of chunks(bodies)) {
        for (const r of await sendOrders(
          chunk.map((i) => bodies[i] ?? {}),
          false,
        )) {
          if (r === 'created') sum.created += 1;
          if (r === 'updated') sum.updated += 1;
        }
        sent += chunk.length;
        setWork(`${String(sent)}/${String(bodies.length)}…`);
      }
    } catch (err) {
      sum.stopped = err instanceof BatchRejected ? sentence(err.rows[0]?.message ?? err.message) : onError(err);
      sum.left = bodies.length - sent;
    }
    setWork(null);
    setDone(sum);
    onImported();
  };
  // Алдаатай мөрийг эхэнд нь: засах зүйл нь тэр.
  const shown = state ? [...bad, ...state.rows.filter((r) => r.body)].slice(0, VISIBLE) : [];

  return (
    <div className="geo__form">
      <header className="geo__head">
        <h2>{t('Excel-ээс оруулах')}</h2>
      </header>
      <div className="geo__fields">
        {done ? (
          <div role="status">
            <p className="nm-strong">
              {t(
                '{0} захиалга нэмэгдлээ{1}',
                done.created,
                done.updated > 0 && t(', {0} шинэчлэгдлээ', String(done.updated)),
              )}
            </p>
            {done.stopped && (
              <p className="nm-field__error" role="alert">
                {t(
                  'Дундаа зогслоо: {0}. Үлдсэн {1} мөр ороогүй байж болзошгүй. Жагсаалтаа шалгаад файлаа дахин оруулна уу. Кодтой мөр давхардахгүй.',
                  done.stopped,
                  done.left,
                )}
              </p>
            )}
          </div>
        ) : (
          <>
            <div className="nm-field">
              <span className="nm-field__label">{t('Excel (.xlsx) эсвэл CSV файл')}</span>
              <input
                id={`${id}-file`}
                type="file"
                className="geo-import__file"
                accept=".xlsx,.csv"
                disabled={work !== null}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) void read(f);
                }}
              />
              <label className="geo-import__pick" htmlFor={`${id}-file`}>
                <span className="nm-btn nm-btn--secondary">{state ? t('Өөр файл') : t('Файл сонгох')}</span>
                {state && <span className="geo-import__name">{state.file}</span>}
              </label>
              {error && (
                <span className="nm-field__error" role="alert">
                  {error}
                </span>
              )}
              {work && !state && (
                <span className="nm-field__hint" role="status">
                  {work}
                </span>
              )}
            </div>
            {!state && (
              <>
                <p className="nm-field__hint">
                  {t(
                    'Заавал байх багана: «Хүргэх хаяг». Цэгийн нэр, код эсвэл хаягтай яг таарвал байршил нь цэгээс ирнэ. «Код» өгвөл дахин оруулахад давхардахгүй, шинэчлэгдэнэ.',
                  )}
                </p>
                <a
                  className="nm-btn nm-btn--secondary nm-btn--sm ord-add"
                  href="/templates/nomada-orders.xlsx"
                  download
                >
                  {t('Загвар файл татах')}
                </a>
              </>
            )}
            {placesFailed && (
              <p className="nm-field__hint">{t('Бүртгэлтэй цэгүүд ачаалагдсангүй: хаягийг цэгтэй тааруулахгүй.')}</p>
            )}
            {state && (
              <>
                <ul className="ord-sum">
                  {count('created') > 0 && <li>{t('{0} шинэ', count('created'))}</li>}
                  {count('updated') > 0 && <li>{t('{0} шинэчлэгдэнэ', count('updated'))}</li>}
                  {count('unchanged') > 0 && <li>{t('{0} өөрчлөлтгүй', count('unchanged'))}</li>}
                  {bad.length > 0 && <li className="is-bad">{t('{0} алдаатай, орохгүй', bad.length)}</li>}
                </ul>
                {unmarked > 0 && (
                  <p className="nm-field__hint">
                    {t(
                      '{0} хаягийн байршил тодорхойгүй. Оруулсны дараа «Байршилгүй» шүүлтүүрээр олж тэмдэглэнэ.',
                      unmarked,
                    )}
                  </p>
                )}
                {noCode > 0 && (
                  <p className="nm-field__hint">{t('{0} мөр кодгүй: файлаа дахин оруулбал давхардана.', noCode)}</p>
                )}
                {state.ignored.length > 0 && (
                  <p className="nm-field__hint">{t('Танигдаагүй багана орохгүй: {0}', state.ignored.join(', '))}</p>
                )}
                <ul className="ord-rows">
                  {shown.map((r) => (
                    <li key={r.n} className={r.body ? undefined : 'is-bad'}>
                      <span className="nm-muted nm-num">{r.n}</span>
                      <div>
                        <div className="ord-rows__title">{r.title}</div>
                        {r.errors.map((m) => (
                          <div key={m} className="nm-field__error">
                            {m}
                          </div>
                        ))}
                      </div>
                      <span className="nm-muted">
                        {r.result && RESULT[r.result]}
                        {r.body && !r.located && t(' · байршилгүй')}
                      </span>
                    </li>
                  ))}
                </ul>
                {state.rows.length > VISIBLE && (
                  <p className="nm-field__hint">
                    {t('Нийт {0} мөрийн эхний {1}-г харуулав.', state.rows.length, VISIBLE)}
                  </p>
                )}
              </>
            )}
          </>
        )}
      </div>
      <footer className="geo__foot">
        {done ? (
          <button type="button" className="nm-btn nm-btn--primary" onClick={onClose}>
            {t('Хаах')}
          </button>
        ) : (
          <>
            <button
              type="button"
              className="nm-btn nm-btn--secondary"
              disabled={state !== null && work !== null}
              onClick={onClose}
            >
              {t('Болих')}
            </button>
            <button
              type="button"
              className="nm-btn nm-btn--primary nm-num"
              disabled={work !== null || ready.length === 0}
              onClick={() => {
                void submit();
              }}
            >
              {state && work ? work : t('Оруулах{0}', ready.length > 0 ? ` (${String(ready.length)})` : '')}
            </button>
          </>
        )}
      </footer>
    </div>
  );
}
