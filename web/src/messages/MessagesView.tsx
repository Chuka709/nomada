'use client';
// Машины мессежийн түүх: төхөөрөмжөөс ирсэн бичлэг бүр, түүхий параметртэй. Ижил хугацааг CSV-ээр татна.
import { localeTag, t } from '@/i18n/t';
import Link from 'next/link';
import { Fragment, type SyntheticEvent, useEffect, useId, useRef, useState } from 'react';
import { toLogin } from '@/shell/to-login';
import { networkText } from '@/network/network-text';
import { type Preset, presetRange, PRESETS } from '@/track/track-api';
import { AuthRequiredError } from '@/units/load-states';
import { canConfigureUnits, loadUnit, UnitSaveError } from '@/units/unit-form';
import { distance, speedUnit } from '@/ui/units';
import {
  csvName,
  exportCsv,
  filterParams,
  formatParam,
  loadMessages,
  localTime,
  type Message,
  messageKey,
  type Order,
  parseRange,
  type Range,
  toLocalInput,
} from './messages-api';
import { mapLink } from '@/units/map-link';

const QUALITY: Record<string, string> = {
  OK: t('Зөв'),
  NO_POSITION: t('Байршилгүй'),
  NO_FIX: t('GPS тогтоогүй'),
  OUT_OF_RANGE: t('Боломжгүй цэг'),
  JUMP: t('Үсэрсэн'),
  SPEED: t('Хурд бодит бус'),
};
const COLS = 10;

type Query = { range: Range; order: Order };
type Result = { q: Query; rows: Message[]; next: string | null; error: string | null };
type Exporting = { state: 'idle' } | { state: 'busy'; rows: number } | { state: 'done' | 'error'; text: string };

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : t('Ачаалж чадсангүй'));
const count = (n: number): string => n.toLocaleString(localeTag());

function delay(m: Message): string {
  const s = Math.round((Date.parse(m.server_time) - Date.parse(m.device_time)) / 1000);
  if (s < 0) return t('−{0} сек', String(-s));
  if (s < 120) return t('{0} сек', String(s));
  if (s < 7200) return t('{0} мин', String(Math.round(s / 60)));
  if (s < 172_800) return t('{0} цаг', String(Math.round(s / 3600)));
  return t('{0} хоног', String(Math.round(s / 86_400)));
}

export default function MessagesView({ unitId }: { unitId: string }) {
  const id = useId();
  const [name, setName] = useState<string | null>(null);
  const [canConfigure, setCanConfigure] = useState(false);
  const [preset, setPreset] = useState<Preset | 'custom'>('day');
  const [query, setQuery] = useState<Query | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [more, setMore] = useState(false);
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [exp, setExp] = useState<Exporting>({ state: 'idle' });
  const exporting = useRef<AbortController | null>(null);

  useEffect(() => {
    let cancelled = false;
    // «Одоо»-г сервер дээр биш, хөтөч дээр тооцно (hydration, цагийн бүс).
    Promise.resolve(presetRange('day', new Date())).then(
      (range) => {
        if (!cancelled) setQuery((q) => q ?? { range, order: 'desc' });
      },
      () => undefined,
    );
    void canConfigureUnits().then((ok) => {
      if (!cancelled) setCanConfigure(ok);
    });
    loadUnit(unitId).then(
      (u) => {
        if (!cancelled) setName(u.name);
      },
      (err: unknown) => {
        // Нэр нь чимэг: олдохгүй бол мессежийн хүсэлт өөрөө алдааг харуулна.
        if (!cancelled && err instanceof UnitSaveError && err.status === 401) toLogin();
      },
    );
    return () => {
      cancelled = true;
      exporting.current?.abort();
    };
  }, [unitId]);

  useEffect(() => {
    if (!query) return;
    const ac = new AbortController();
    loadMessages(unitId, query.range, query.order, null, { signal: ac.signal }).then(
      (p) => {
        if (!ac.signal.aborted) setResult({ q: query, rows: p.data, next: p.next_cursor, error: null });
      },
      (err: unknown) => {
        if (ac.signal.aborted) return;
        if (err instanceof AuthRequiredError) toLogin();
        else setResult({ q: query, rows: [], next: null, error: messageOf(err) });
      },
    );
    return () => {
      ac.abort();
    };
  }, [unitId, query]);

  const shown = result && result.q === query ? result : null;

  const run = (q: Query): void => {
    exporting.current?.abort();
    setExp({ state: 'idle' });
    setOpen(new Set());
    setRangeError(null);
    setQuery(q);
  };
  const order: Order = query?.order ?? 'desc';

  const choose = (p: Preset | 'custom'): void => {
    setPreset(p);
    if (p === 'custom') {
      const r = query?.range ?? presetRange('day', new Date());
      setFrom(toLocalInput(r.from));
      setTo(toLocalInput(r.to));
      return;
    }
    run({ range: presetRange(p, new Date()), order });
  };
  const submit = (e: SyntheticEvent<HTMLFormElement>): void => {
    e.preventDefault();
    if (preset !== 'custom') {
      run({ range: presetRange(preset, new Date()), order });
      return;
    }
    const r = parseRange(from, to);
    if (typeof r === 'string') setRangeError(r);
    else run({ range: r, order });
  };

  const loadMore = async (): Promise<void> => {
    if (!shown?.next || more) return;
    setMore(true);
    try {
      const p = await loadMessages(unitId, shown.q.range, shown.q.order, shown.next);
      setResult((cur) =>
        cur?.q === shown.q ? { ...cur, rows: [...cur.rows, ...p.data], next: p.next_cursor, error: null } : cur,
      );
    } catch (err) {
      if (err instanceof AuthRequiredError) toLogin();
      else setResult((cur) => (cur?.q === shown.q ? { ...cur, error: messageOf(err) } : cur));
    } finally {
      setMore(false);
    }
  };

  const download = async (): Promise<void> => {
    if (!query) return;
    const ac = new AbortController();
    exporting.current = ac;
    setExp({ state: 'busy', rows: 0 });
    try {
      const r = await exportCsv(unitId, query.range, {
        signal: ac.signal,
        onProgress: (rows) => {
          if (!ac.signal.aborted) setExp({ state: 'busy', rows });
        },
      });
      if (ac.signal.aborted) return;
      const url = URL.createObjectURL(new Blob(r.parts, { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = csvName(name ?? 'mashin', query.range);
      a.click();
      setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 60_000);
      setExp({
        state: 'done',
        text:
          t('{0} мессеж татагдлаа', count(r.rows)) +
          (r.rowsTruncated ? t('. Дээд хязгаарт хүрсэн тул үлдсэнийг богино хугацаагаар татна уу') : '') +
          (r.paramsTruncated ? t('. Параметр хэт олон тул эхний 500 нь орсон') : ''),
      });
    } catch (err) {
      if (ac.signal.aborted) return;
      if (err instanceof AuthRequiredError) toLogin();
      else setExp({ state: 'error', text: t('CSV татаж чадсангүй. {0}', messageOf(err)) });
    }
  };

  const toggle = (key: string): void => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  };

  return (
    <div className="units-page msgs">
      <div className="nm-pagehead">
        <h1>
          <span className="nm-crumbs" aria-label={t('Зам#хуудас')}>
            <Link href="/units">{t('Машинууд')}</Link>
            <span aria-hidden="true">/</span>
          </span>{' '}
          {name ?? t('Машин')} <span className="nm-muted units-page__total">{t('мессеж')}</span>
        </h1>
        <div className="units-page__actions">
          <Link href={mapLink(unitId, 'track')} className="nm-btn nm-btn--secondary">
            {t('Явсан зам')}
          </Link>
          <Link href={`/units/network?unit=${encodeURIComponent(unitId)}`} className="nm-btn nm-btn--secondary">
            {t('Сүлжээ')}
          </Link>
          {canConfigure && (
            <Link href={`/units/${encodeURIComponent(unitId)}/connections`} className="nm-btn nm-btn--secondary">
              {t('Холболт')}
            </Link>
          )}
          {exp.state === 'busy' ? (
            <button
              type="button"
              className="nm-btn nm-btn--secondary"
              onClick={() => {
                exporting.current?.abort();
                setExp({ state: 'idle' });
              }}
            >
              {t('Болих')}
            </button>
          ) : (
            <button
              type="button"
              className="nm-btn nm-btn--primary"
              disabled={!shown || shown.rows.length === 0}
              onClick={() => void download()}
            >
              {t('CSV татах')}
            </button>
          )}
        </div>
      </div>

      <form className="nm-toolbar" onSubmit={submit} noValidate>
        <label className="nm-sr" htmlFor={`${id}-p`}>
          {t('Хугацаа')}
        </label>
        <select
          id={`${id}-p`}
          className="nm-select msgs__period"
          value={preset}
          onChange={(e) => {
            choose(e.target.value as Preset | 'custom');
          }}
        >
          {PRESETS.map((p) => (
            <option key={p.key} value={p.key}>
              {p.label}
            </option>
          ))}
          <option value="custom">{t('Хугацаа сонгох…')}</option>
        </select>
        {preset === 'custom' ? (
          <>
            <input
              type="datetime-local"
              className="nm-input msgs__time"
              aria-label={t('Эхлэх#цаг')}
              aria-invalid={rangeError !== null}
              value={from}
              onChange={(e) => {
                setFrom(e.target.value);
              }}
            />
            <span aria-hidden="true">–</span>
            <input
              type="datetime-local"
              className="nm-input msgs__time"
              aria-label={t('Дуусах#цаг')}
              aria-invalid={rangeError !== null}
              value={to}
              onChange={(e) => {
                setTo(e.target.value);
              }}
            />
          </>
        ) : null}
        <button type="submit" className="nm-btn nm-btn--secondary">
          {preset === 'custom' ? t('Харуулах') : t('Шинэчлэх')}
        </button>
        {rangeError ? (
          <span className="nm-field__error" role="alert">
            {rangeError}
          </span>
        ) : null}
        <span className="nm-spacer" />
        <input
          type="search"
          className="nm-input msgs__filter"
          placeholder={t('Параметр: pwr, io_239')}
          aria-label={t('Параметрийн нэрээр шүүх')}
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value);
          }}
        />
      </form>

      <div className="units-page__table" aria-busy={!shown}>
        {!shown ? (
          <p className="nm-muted units-page__msg" role="status">
            {t('Ачаалж байна…')}
          </p>
        ) : shown.rows.length === 0 ? (
          shown.error ? (
            <div className="nm-notice nm-notice--danger units-page__msg" role="alert">
              <div>
                <div className="nm-notice__title">{t('Мессежийг ачаалж чадсангүй')}</div>
                {shown.error}
              </div>
            </div>
          ) : (
            <p className="nm-muted units-page__msg">{t('Энэ хугацаанд мессеж ирээгүй. Өөр хугацаа сонгоно уу.')}</p>
          )
        ) : (
          <table className="nm-table" aria-label={t('Мессежүүд')}>
            <thead>
              <tr>
                <th scope="col" aria-sort={order === 'desc' ? 'descending' : 'ascending'}>
                  <button
                    type="button"
                    className="msgs__sort"
                    title={order === 'desc' ? t('Хуучнаас нь харуулах') : t('Шинээс нь харуулах')}
                    onClick={() => {
                      run({ range: shown.q.range, order: order === 'desc' ? 'asc' : 'desc' });
                    }}
                  >
                    {t('Цаг#мөч')} <span aria-hidden="true">{order === 'desc' ? '↓' : '↑'}</span>
                  </button>
                </th>
                <th scope="col" className="is-num" title={t('Төхөөрөмж бичсэнээс сервер хүлээн авах хүртэл')}>
                  {t('Хоцролт')}
                </th>
                <th scope="col">{t('Сүлжээ')}</th>
                <th scope="col">{t('Байршил')}</th>
                <th scope="col" className="is-num">
                  {t('Хурд, {0}', speedUnit())}
                </th>
                <th scope="col" className="is-num">
                  {t('Чиглэл')}
                </th>
                <th scope="col" className="is-num">
                  {t('Дагуул')}
                </th>
                <th scope="col">{t('Чанар')}</th>
                <th scope="col">{t('Асаалт')}</th>
                <th scope="col">{t('Параметр')}</th>
              </tr>
            </thead>
            <tbody>
              {shown.rows.map((m) => (
                <Row key={messageKey(m)} m={m} filter={filter} open={open.has(messageKey(m))} onToggle={toggle} />
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="units-page__foot nm-muted">
        <span className="nm-num" role="status">
          {exp.state === 'busy'
            ? t('CSV бэлтгэж байна… {0} мессеж', count(exp.rows))
            : exp.state === 'done'
              ? exp.text
              : shown && shown.rows.length > 0
                ? t('{0} мессеж{1}', count(shown.rows.length), shown.next ? t(' (цааш бий)') : '')
                : ''}
        </span>
        {exp.state === 'error' ? (
          <span className="nm-field__error" role="alert">
            {exp.text}
          </span>
        ) : shown?.error && shown.rows.length > 0 ? (
          <span className="nm-field__error" role="alert">
            {shown.error}
          </span>
        ) : null}
        {shown?.next ? (
          <button
            type="button"
            className="nm-btn nm-btn--secondary nm-btn--sm"
            disabled={more}
            onClick={() => void loadMore()}
          >
            {more ? t('Ачаалж байна…') : t('Цааш ачаалах')}
          </button>
        ) : null}
      </div>
    </div>
  );
}

const Dash = () => <span className="nm-muted">—</span>;

function Row({
  m,
  filter,
  open,
  onToggle,
}: {
  m: Message;
  filter: string;
  open: boolean;
  onToggle: (key: string) => void;
}) {
  const p = m.position;
  const params = filterParams(m.params, filter);
  const time = localTime(m.device_time);
  const bad = m.quality !== null && m.quality !== 'OK';
  return (
    <Fragment>
      <tr>
        <td className="nm-num">{time}</td>
        <td className="is-num" title={t('Хүлээн авсан: {0}', localTime(m.server_time))}>
          {delay(m)}
          {m.late && <small className="msgs__late">{t('нөхөж ирсэн')}</small>}
        </td>
        <td className={m.network.registered === false ? 'msgs__net msgs__bad' : 'msgs__net'}>
          {networkText(m.network) ?? <Dash />}
        </td>
        <td className="nm-num">{p ? `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}` : <Dash />}</td>
        <td className="is-num">
          {typeof p?.speed_kmh === 'number' ? Number(distance(p.speed_kmh).toFixed(1)) : <Dash />}
        </td>
        <td className="is-num">{p?.course_deg == null ? <Dash /> : `${String(p.course_deg)}°`}</td>
        <td className="is-num">{p?.satellites ?? <Dash />}</td>
        <td className={bad ? 'msgs__bad' : undefined}>
          {m.quality === null ? <Dash /> : (QUALITY[m.quality] ?? m.quality)}
        </td>
        <td>{m.ignition === null ? <Dash /> : m.ignition ? t('Асаалттай') : t('Унтарсан')}</td>
        <td>
          {params.length === 0 ? (
            <Dash />
          ) : (
            <button
              type="button"
              className="msgs__params"
              aria-expanded={open}
              aria-label={t('{0}: {1} параметр', time, String(params.length))}
              onClick={() => {
                onToggle(messageKey(m));
              }}
            >
              <span className="msgs__caret" aria-hidden="true">
                {open ? '▾' : '▸'}
              </span>
              <span className="msgs__inline">
                {params.map(([k, v]) => (
                  <span key={k}>
                    <span className="nm-muted">{k}</span> {formatParam(v)}
                  </span>
                ))}
              </span>
            </button>
          )}
        </td>
      </tr>
      {open && params.length > 0 ? (
        <tr className="msgs__detail">
          <td colSpan={COLS}>
            <dl>
              {params.map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{formatParam(v)}</dd>
                </div>
              ))}
            </dl>
          </td>
        </tr>
      ) : null}
    </Fragment>
  );
}
