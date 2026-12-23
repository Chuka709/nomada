'use client';
// Excel/CSV импорт: файлыг хөтөч дээр уншиж, серверээр шалгуулж, мөр бүрийн дүнг харуулсны дараа л бүртгэнэ.
import { useId, useState } from 'react';
import { BatchRejected } from '@/geofences/geofence-api';
import { chunks } from '@/geofences/import-file';
import { type ImportRow, type ImportRows, toOrders } from './import-rows';
import { type RowResult, sendOrders } from './orders-api';
import type { PlaceIndex } from './place-match';
import { readSheet, SheetError } from './sheet';

type Checked = ImportRow & { result: RowResult | null };
interface State {
  file: string;
  rows: Checked[];
  ignored: string[];
}
const RESULT: Record<RowResult, string> = { created: 'Шинэ', updated: 'Шинэчлэгдэнэ', unchanged: 'Өөрчлөлтгүй' };
const VISIBLE = 300;

/** Мөр бүрийг бичихгүйгээр шалгуулна; буруу мөрийг тэмдэглээд үлдсэнийг дахин шалгана. */
async function check(parsed: ImportRows, onProgress: (n: number) => void): Promise<Checked[]> {
  const rows: Checked[] = parsed.rows.map((r) => ({ ...r, result: null }));
  const good = rows.flatMap((r, i) => (r.body ? [i] : []));
  let done = 0;
  for (const chunk of chunks(good.map((i) => rows[i]?.body))) {
    let left = chunk.map((c) => good[c] ?? -1);
    while (left.length > 0) {
      const now = left;
      try {
        const results = await sendOrders(
          now.map((i) => rows[i]?.body ?? {}),
          true,
        );
        results.forEach((result, k) => {
          const row = rows[now[k] ?? -1];
          if (row) row.result = result;
        });
        left = [];
      } catch (err) {
        if (!(err instanceof BatchRejected)) throw err;
        const bad = new Map(err.rows.map((r) => [r.index, r.message]));
        left = now.filter((_, k) => !bad.has(k));
        if (left.length === now.length) throw err;
        bad.forEach((message, k) => {
          const row = rows[now[k] ?? -1];
          if (!row) return;
          row.errors = [...row.errors, message.replace(/^\w+: /, '')];
          row.body = null;
        });
      }
    }
    done += chunk.length;
    onProgress(done);
  }
  return rows;
}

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
    setWork('Уншиж байна…');
    try {
      const parsed = toOrders(await readSheet(f), places, tz);
      const total = parsed.rows.length;
      const rows = await check(parsed, (n) => {
        setWork(`Шалгаж байна… ${String(n)}/${String(total)}`);
      });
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
      sum.stopped = err instanceof BatchRejected ? (err.rows[0]?.message ?? err.message) : onError(err);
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
        <h2>Excel-ээс оруулах</h2>
      </header>
      <div className="geo__fields">
        {done ? (
          <div role="status">
            <p className="nm-strong">
              {done.created} захиалга нэмэгдлээ{done.updated > 0 && `, ${String(done.updated)} шинэчлэгдлээ`}
            </p>
            {done.stopped && (
              <p className="nm-field__error" role="alert">
                Дундаа зогслоо: {done.stopped}. Үлдсэн {done.left} мөр ороогүй байж болзошгүй. Жагсаалтаа шалгаад файлаа
                дахин оруулна уу. Кодтой мөр давхардахгүй.
              </p>
            )}
          </div>
        ) : (
          <>
            <div className="nm-field">
              <span className="nm-field__label">Excel (.xlsx) эсвэл CSV файл</span>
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
                <span className="nm-btn nm-btn--secondary">{state ? 'Өөр файл' : 'Файл сонгох'}</span>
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
                  Заавал байх багана: «Хүргэх хаяг». Цэгийн нэр, код эсвэл хаягтай яг таарвал байршил нь цэгээс ирнэ.
                  «Код» өгвөл дахин оруулахад давхардахгүй, шинэчлэгдэнэ.
                </p>
                <a
                  className="nm-btn nm-btn--secondary nm-btn--sm ord-add"
                  href="/templates/nomada-orders.xlsx"
                  download
                >
                  Загвар файл татах
                </a>
              </>
            )}
            {placesFailed && (
              <p className="nm-field__hint">Бүртгэлтэй цэгүүд ачаалагдсангүй: хаягийг цэгтэй тааруулахгүй.</p>
            )}
            {state && (
              <>
                <ul className="ord-sum">
                  {count('created') > 0 && <li>{count('created')} шинэ</li>}
                  {count('updated') > 0 && <li>{count('updated')} шинэчлэгдэнэ</li>}
                  {count('unchanged') > 0 && <li>{count('unchanged')} өөрчлөлтгүй</li>}
                  {bad.length > 0 && <li className="is-bad">{bad.length} алдаатай, орохгүй</li>}
                </ul>
                {unmarked > 0 && (
                  <p className="nm-field__hint">
                    {unmarked} хаягийн байршил тодорхойгүй. Оруулсны дараа «Байршилгүй» шүүлтүүрээр олж тэмдэглэнэ.
                  </p>
                )}
                {noCode > 0 && <p className="nm-field__hint">{noCode} мөр кодгүй: файлаа дахин оруулбал давхардана.</p>}
                {state.ignored.length > 0 && (
                  <p className="nm-field__hint">Танигдаагүй багана орохгүй: {state.ignored.join(', ')}</p>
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
                        {r.body && !r.located && ' · байршилгүй'}
                      </span>
                    </li>
                  ))}
                </ul>
                {state.rows.length > VISIBLE && (
                  <p className="nm-field__hint">
                    Нийт {state.rows.length} мөрийн эхний {VISIBLE}-г харуулав.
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
            Хаах
          </button>
        ) : (
          <>
            <button
              type="button"
              className="nm-btn nm-btn--secondary"
              disabled={state !== null && work !== null}
              onClick={onClose}
            >
              Болих
            </button>
            <button
              type="button"
              className="nm-btn nm-btn--primary nm-num"
              disabled={work !== null || ready.length === 0}
              onClick={() => {
                void submit();
              }}
            >
              {state && work ? work : `Оруулах${ready.length > 0 ? ` (${String(ready.length)})` : ''}`}
            </button>
          </>
        )}
      </footer>
    </div>
  );
}
