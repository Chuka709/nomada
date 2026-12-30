'use client';
// Машины холболтын түүх: төхөөрөмж хэзээ холбогдож, хэзээ, яагаад салсан.
import { localeTag, t } from '@/i18n/t';
import Link from 'next/link';
import { type SyntheticEvent, useEffect, useId, useState } from 'react';
import { GeofencesError } from '@/geofences/geofence-api';
import { localTime, parseRange, type Range, toLocalInput } from '@/messages/messages-api';
import { duration } from '@/reports/report-format';
import { toLogin } from '@/shell/to-login';
import { type Preset, presetRange, PRESETS } from '@/track/track-api';
import { loadUnit } from '@/units/unit-form';
import {
  type Connection,
  lastedMs,
  loadConnections,
  offlineBeforeMs,
  reasonText,
  silentBeforeEnd,
} from './connections-api';

type Result = { range: Range; rows: Connection[]; next: string | null; error: string | null; at: number };

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : t('Ачаалж чадсангүй'));
const count = (n: number): string => n.toLocaleString(localeTag());
const signedOut = (err: unknown): boolean => err instanceof GeofencesError && err.status === 401;
const Dash = () => <span className="nm-muted">—</span>;

export default function ConnectionsView({ unitId }: { unitId: string }) {
  const id = useId();
  const [name, setName] = useState<string | null>(null);
  const [preset, setPreset] = useState<Preset | 'custom'>('day');
  const [range, setRange] = useState<Range | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [more, setMore] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // «Одоо»-г сервер дээр биш, хөтөч дээр тооцно (hydration, цагийн бүс).
    void Promise.resolve(presetRange('day', new Date())).then((r) => {
      if (!cancelled) setRange((cur) => cur ?? r);
    });
    // Нэр нь чимэг: олдохгүй бол түүхийн хүсэлт өөрөө алдааг харуулна.
    loadUnit(unitId).then(
      (u) => {
        if (!cancelled) setName(u.name);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [unitId]);

  useEffect(() => {
    if (!range) return;
    let cancelled = false;
    loadConnections(unitId, range, null).then(
      (p) => {
        if (!cancelled) setResult({ range, rows: p.data, next: p.next_cursor, error: null, at: Date.now() });
      },
      (err: unknown) => {
        if (cancelled) return;
        if (signedOut(err)) toLogin();
        else setResult({ range, rows: [], next: null, error: messageOf(err), at: Date.now() });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [unitId, range]);

  const shown = result && result.range === range ? result : null;

  const run = (r: Range): void => {
    setRangeError(null);
    setRange(r);
  };
  const choose = (p: Preset | 'custom'): void => {
    setPreset(p);
    if (p !== 'custom') {
      run(presetRange(p, new Date()));
      return;
    }
    const r = range ?? presetRange('day', new Date());
    setFrom(toLocalInput(r.from));
    setTo(toLocalInput(r.to));
  };
  const submit = (e: SyntheticEvent<HTMLFormElement>): void => {
    e.preventDefault();
    const r = preset === 'custom' ? parseRange(from, to) : presetRange(preset, new Date());
    if (typeof r === 'string') setRangeError(r);
    else run(r);
  };
  const loadMore = async (): Promise<void> => {
    if (!shown?.next || more) return;
    setMore(true);
    try {
      const p = await loadConnections(unitId, shown.range, shown.next);
      setResult((cur) =>
        cur?.range === shown.range ? { ...cur, rows: [...cur.rows, ...p.data], next: p.next_cursor, error: null } : cur,
      );
    } catch (err) {
      if (signedOut(err)) toLogin();
      else setResult((cur) => (cur?.range === shown.range ? { ...cur, error: messageOf(err) } : cur));
    } finally {
      setMore(false);
    }
  };

  return (
    <div className="units-page msgs">
      <div className="nm-pagehead">
        <h1>
          <span className="nm-crumbs" aria-label={t('Зам#хуудас')}>
            <Link href="/units">{t('Машинууд')}</Link>
            <span aria-hidden="true">/</span>
          </span>{' '}
          {name ?? t('Машин')} <span className="nm-muted units-page__total">{t('холболтын түүх')}</span>
        </h1>
        <div className="units-page__actions">
          <Link href={`/units/${encodeURIComponent(unitId)}/messages`} className="nm-btn nm-btn--secondary">
            {t('Мессеж')}
          </Link>
          <Link href={`/units/network?unit=${encodeURIComponent(unitId)}`} className="nm-btn nm-btn--secondary">
            {t('Сүлжээ')}
          </Link>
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
                <div className="nm-notice__title">{t('Холболтын түүхийг ачаалж чадсангүй')}</div>
                {shown.error}
              </div>
            </div>
          ) : (
            <p className="nm-muted units-page__msg">
              {t('Энэ хугацаанд төхөөрөмж холбогдоогүй. Түүх сүүлийн 30 хоногоор хадгалагдана.')}
            </p>
          )
        ) : (
          <table className="nm-table" aria-label={t('Холболтын түүх')}>
            <thead>
              <tr>
                <th scope="col">{t('Холбогдсон')}</th>
                <th scope="col">{t('Салсан#холболт')}</th>
                <th scope="col">{t('Шалтгаан')}</th>
                <th scope="col" className="is-num">
                  {t('Үргэлжилсэн')}
                </th>
                <th
                  scope="col"
                  className="is-num"
                  title={t('Өмнөх холболт тасарснаас энэ удаа холбогдох хүртэл өнгөрсөн хугацаа')}
                >
                  {t('Өмнө нь холбоогүй')}
                </th>
                <th scope="col" className="is-num">
                  {t('Мессеж')}
                </th>
                <th scope="col" className="is-num" title={t('Мессежээс задарсан бичлэг: байршил, мэдрэгч')}>
                  {t('Бичлэг')}
                </th>
                <th scope="col">{t('Протокол')}</th>
                <th scope="col">{t('IP хаяг')}</th>
              </tr>
            </thead>
            <tbody>
              {shown.rows.map((c, i) => (
                <Row key={c.connection_id} c={c} older={shown.rows[i + 1]} now={shown.at} />
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="units-page__foot nm-muted">
        <span className="nm-num" role="status">
          {shown && shown.rows.length > 0
            ? t('{0} холболт{1}', count(shown.rows.length), shown.next ? t(' (цааш бий)') : '')
            : ''}
        </span>
        {shown?.error && shown.rows.length > 0 ? (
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

function Row({ c, older, now }: { c: Connection; older: Connection | undefined; now: number }) {
  const offline = offlineBeforeMs(c, older);
  const ours = c.close_reason === 'data_error' || c.close_reason === 'server_error';
  return (
    <tr>
      <td className="nm-num">{localTime(c.connected_at)}</td>
      <td className="nm-num">
        {c.state === 'open' ? t('Одоо холбоотой') : c.disconnected_at ? localTime(c.disconnected_at) : <Dash />}
        {silentBeforeEnd(c) && (
          <small className="msgs__seen">{t('сүүлийн мессеж {0}', localTime(c.last_message_at))}</small>
        )}
      </td>
      <td className={ours ? 'msgs__bad' : undefined}>{reasonText(c) ?? <Dash />}</td>
      <td className="is-num">{duration(lastedMs(c, now))}</td>
      <td className="is-num">{offline === null ? <Dash /> : duration(offline)}</td>
      <td className="is-num">{count(c.messages)}</td>
      <td className="is-num">{count(c.records)}</td>
      <td>{c.protocol}</td>
      <td className="nm-num">{c.remote_address ?? <Dash />}</td>
    </tr>
  );
}
