'use client';
// Машинуудын жагсаалт (дизайн систем: ScreenUnits). Бүртгэл + нэмэлт талбар нэг удаа ачаалагдана; төлөв нь газрын
// зурагтай ижил store-д (Centrifugo эсвэл 10 сек polling, 15 мин-аар offline) — төлөв, шүүлтүүрийн тоо, «сүүлийн
// мессеж» хуудсыг дахин ачаалахгүйгээр шинэчлэгдэнэ. Эрэмбэ нэрээр тул мөрүүд үсрэхгүй. Хайлт, хуудаслалт клиент талд. «Төрөл» харагдац — машины өнгө/icon, «Төлөв» — зөвхөн тэмдэг.
import { localeTag, t as tr } from '@/i18n/t';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { connectRealtime, type RealtimeStatus } from '@/realtime/connect';
import { createPollFallback } from '@/realtime/poll-fallback';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { toLogin } from '@/shell/to-login';
import { StatusGlyph, UnitBadge } from '@/ui/UnitBadge';
import { UNIT_STATUS_LABEL } from '@/ui/unit-visuals';
import { dateTime, userZone } from '@/ui/zone';
import { AuthRequiredError, loadAllStates, type TenantBlock, TenantBlockedError } from './load-states';
import { LIST_COLUMNS as MAX_CUSTOM_COLUMNS } from './unit-fields-api';
import { activeTag, countTags, MAX_TAG_UNITS } from './tags';
import { canConfigureUnits } from './unit-form';
import { iconOf, loadUnitRows } from './unit-info';
import {
  buildRows,
  countByStatus,
  type FieldDef,
  filterRows,
  formatAge,
  formatCustom,
  FUEL_LABEL,
  loadFieldDefs,
  RECORD_FIELDS,
  sortRows,
  STATUS_FILTERS,
  type StatusFilter,
  UnitRecord,
  type UnitRow,
} from './units-list';
import { createUnitsStore } from './units-store';
import type { UnitState } from './unit-state';
import { Sheet } from '@/ui/Sheet';
import { mapLink } from './map-link';

const TagUnits = dynamic(() => import('./TagUnits'), { ssr: false });

const PAGE_SIZE = 50;
/** Нэмэлт талбараас хүснэгтэд харуулах багана (дарааллаар эхнийх нь). Бусад нь машины хуудсанд. */
const FILTER_LABEL: Record<StatusFilter, string> = {
  all: tr('Бүгд'),
  moving: UNIT_STATUS_LABEL.moving,
  idle: UNIT_STATUS_LABEL.idle,
  stopped: UNIT_STATUS_LABEL.stopped,
  no_gps: UNIT_STATUS_LABEL.no_gps,
  offline: UNIT_STATUS_LABEL.offline,
  never: UNIT_STATUS_LABEL.never,
};

type Loaded = { records: UnitRecord[]; fields: FieldDef[] };

const EXPIRE_EVERY_MS = 30_000;
const NO_UNITS: ReadonlyMap<string, UnitState> = new Map();
const LIVE_LABEL: Partial<Record<RealtimeStatus, string>> = {
  live: tr('Бодит цагт шинэчлэгдэнэ'),
  reconnecting: tr('Дахин холбогдож байна — 10 сек тутам шинэчилнэ'),
  forbidden: tr('10 сек тутам шинэчилнэ'),
  error: tr('10 сек тутам шинэчилнэ'),
};
const needsPolling = (s: RealtimeStatus): boolean => s !== 'live' && s !== 'connecting';

export default function UnitsTable({ initialStatus = 'all' }: { initialStatus?: StatusFilter }) {
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<TenantBlock | null>(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<StatusFilter>(initialStatus);
  const [tagChoice, setTag] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [tagging, setTagging] = useState(false);
  const [view, setView] = useState<'type' | 'status'>('type');
  const [page, setPage] = useState(0);
  const [canEdit, setCanEdit] = useState(false);
  const [store] = useState(createUnitsStore);
  const units = useSyncExternalStore(
    store.subscribe,
    () => store.getState().units,
    () => NO_UNITS,
  );
  const [now, setNow] = useState(() => Date.now());
  const [live, setLive] = useState<RealtimeStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    let disconnect: (() => void) | undefined;
    // «Сүүлийн мессеж»-ийн нас ба 15 мин-аар offline (API-тай ижил дүрэм).
    const tick = setInterval(() => {
      const t = Date.now();
      store.getState().expire(t);
      setNow(t);
    }, EXPIRE_EVERY_MS);
    const poll = createPollFallback(store, toLogin);
    const onStatus = (s: RealtimeStatus): void => {
      if (cancelled) return;
      setLive(s);
      if (needsPolling(s)) poll.start();
      else poll.stop();
    };
    void canConfigureUnits().then((ok) => {
      if (!cancelled) setCanEdit(ok);
    });
    Promise.all([loadUnitRows(RECORD_FIELDS, UnitRecord), loadAllStates(), loadFieldDefs()])
      .then(([records, { states }, fields]) => {
        if (cancelled) return;
        store.getState().replaceAll(states);
        // Нэрээр нэг удаа эрэмбэлнэ — төлөв өөрчлөгдөхөд мөрийн байр солигдохгүй.
        setData({ records: sortRows(buildRows(records, [])).map((r) => r.rec), fields });
        setNow(Date.now());
        // Бодит цагийн алдаа жагсаалтыг унагахгүй — polling-д шилжинэ.
        return connectRealtime(store, onStatus, toLogin)
          .then((stop) => {
            if (cancelled) stop();
            else disconnect = stop;
          })
          .catch((err: unknown) => {
            console.error('Бодит цагийн холболт амжилтгүй:', err);
            onStatus('error');
          });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof AuthRequiredError) {
          toLogin();
          return;
        }
        if (err instanceof TenantBlockedError) {
          setBlocked(err.block);
          return;
        }
        console.error(err);
        setError(err instanceof Error ? err.message : tr('Машинуудыг ачаалж чадсангүй'));
      });
    return () => {
      cancelled = true;
      clearInterval(tick);
      poll.stop();
      disconnect?.();
    };
  }, [store]);

  const rows = useMemo<UnitRow[]>(() => (data ? buildRows(data.records, [...units.values()]) : []), [data, units]);
  const counts = useMemo(() => countByStatus(rows), [rows]);
  const tags = useMemo(() => countTags(data?.records ?? []), [data]);
  const tag = activeTag(tags, tagChoice);
  const shown = useMemo(() => filterRows(rows, q, status, tag), [rows, q, status, tag]);
  // Шүүлтээс гарсан машинд далд үйлдэл хийхгүй.
  const chosen = useMemo(() => shown.filter((r) => picked.has(r.rec.id)).map((r) => r.rec), [shown, picked]);
  const toggle = (id: string): void => {
    setPicked((p) => {
      const next = new Set(p);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };
  const retagged = (): void => {
    setTagging(false);
    setPicked(new Set());
    loadUnitRows(RECORD_FIELDS, UnitRecord).then(
      (records) => {
        setData((d) => d && { ...d, records: sortRows(buildRows(records, [])).map((r) => r.rec) });
      },
      (err: unknown) => {
        if (err instanceof AuthRequiredError) toLogin();
        else setError(err instanceof Error ? err.message : tr('Машинуудыг ачаалж чадсангүй'));
      },
    );
  };
  const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const slice = shown.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);
  const customCols = (data?.fields ?? []).slice(0, MAX_CUSTOM_COLUMNS);

  if (blocked) return <TenantBlockedNotice block={blocked} />;

  return (
    <div className="units-page">
      <div className="nm-pagehead">
        <h1>
          {tr('Машинууд')}{' '}
          {data ? (
            <span className="nm-muted nm-num units-page__total">{rows.length.toLocaleString(localeTag())}</span>
          ) : null}
        </h1>
        <div className="units-page__actions">
          <Sheet label={tr('Өөр үйлдэл')}>
            <Link href="/units/silent" className="nm-btn nm-btn--secondary">
              {tr('Мэдээлэл ирээгүй')}
            </Link>
            <Link href="/units/network" className="nm-btn nm-btn--secondary">
              {tr('Сүлжээ')}
            </Link>
            {canEdit ? (
              <>
                <Link href="/units/documents" className="nm-btn nm-btn--secondary">
                  {tr('Баримт бичиг')}
                </Link>
                <Link href="/units/archived" className="nm-btn nm-btn--secondary">
                  {tr('Архив')}
                </Link>
                <Link href="/settings/unit-fields" className="nm-btn nm-btn--secondary">
                  {tr('Нэмэлт талбар')}
                </Link>
                <Link href="/units/import" className="nm-btn nm-btn--secondary">
                  {tr('Файлаас оруулах')}
                </Link>
              </>
            ) : null}
          </Sheet>
          {canEdit ? (
            <Link href="/units/new" className="nm-btn nm-btn--primary">
              {tr('Машин бүртгэх')}
            </Link>
          ) : null}
        </div>
      </div>
      <div className="nm-toolbar">
        <div className="nm-search">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" />
            <path d="m10.5 10.5 3 3" strokeLinecap="round" />
          </svg>
          <input
            className="nm-input"
            type="search"
            placeholder={tr('Нэр, улсын дугаар, марк, шошго')}
            aria-label={tr('Машин хайх')}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(0);
            }}
          />
        </div>
        <div className="nm-segmented" role="group" aria-label={tr('Төлөвөөр шүүх')}>
          {STATUS_FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={status === f}
              onClick={() => {
                setStatus(f);
                setPage(0);
              }}
            >
              {f === 'all' ? null : <StatusGlyph status={f} course={45} />}
              {FILTER_LABEL[f]}
              {data ? <span className="nm-count">{counts[f]}</span> : null}
            </button>
          ))}
        </div>
        <span className="nm-spacer" />
        <div className="units-page__right">
          {tags.length > 0 && (
            <select
              className="nm-select units-page__tag"
              aria-label={tr('Шошгоор шүүх')}
              value={tag}
              onChange={(e) => {
                setTag(e.target.value);
                setPage(0);
              }}
            >
              <option value="">{tr('Бүх шошго')}</option>
              {tags.map((c) => (
                <option key={c.tag} value={c.tag}>
                  {c.tag} ({c.units})
                </option>
              ))}
            </select>
          )}
          <div className="nm-viewswitch" role="group" aria-label={tr('Машиныг харуулах')}>
            <button
              type="button"
              aria-pressed={view === 'status'}
              onClick={() => {
                setView('status');
              }}
            >
              <StatusGlyph status="moving" course={45} />
              {tr('Төлөв')}
            </button>
            <button
              type="button"
              aria-pressed={view === 'type'}
              onClick={() => {
                setView('type');
              }}
            >
              <UnitBadge icon="truck" color="silver" size="sm" />
              {tr('Төрөл')}
            </button>
          </div>
        </div>
      </div>

      <div className="units-page__table">
        {error ? (
          <div className="nm-notice nm-notice--danger units-page__msg" role="alert">
            <div>
              <div className="nm-notice__title">{tr('Машинуудыг ачаалж чадсангүй')}</div>
              {error}
            </div>
          </div>
        ) : !data ? (
          <p className="nm-muted units-page__msg" role="status">
            {tr('Ачаалж байна…')}
          </p>
        ) : rows.length === 0 ? (
          <p className="nm-muted units-page__msg">{tr('Танд харах эрхтэй машин алга байна.')}</p>
        ) : (
          <table className="nm-table nm-table--cards" aria-label={tr('Машинууд')}>
            <thead>
              <tr>
                {canEdit && (
                  <th scope="col" className="is-check">
                    <label className="units-page__check">
                      <input
                        type="checkbox"
                        aria-label={tr('Шүүсэн бүх машиныг сонгох')}
                        checked={shown.length > 0 && chosen.length === shown.length}
                        ref={(el) => {
                          if (el) el.indeterminate = chosen.length > 0 && chosen.length < shown.length;
                        }}
                        onChange={() => {
                          setPicked(new Set(chosen.length === shown.length ? [] : shown.map((r) => r.rec.id)));
                        }}
                      />
                    </label>
                  </th>
                )}
                <th scope="col">{tr('Машин')}</th>
                <th scope="col">{tr('Төлөв')}</th>
                <th scope="col">{tr('Марк, загвар')}</th>
                <th scope="col" className="is-num">
                  {tr('Он')}
                </th>
                <th scope="col">{tr('Түлш')}</th>
                {customCols.map((f) => (
                  <th scope="col" key={f.key}>
                    {f.label}
                  </th>
                ))}
                <th scope="col" className="is-num">
                  {tr('Сүүлийн мессеж')}
                </th>
                <th scope="col">
                  <span className="nm-sr">{tr('Түүх')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {slice.map((r) => (
                <Row
                  key={r.rec.id}
                  r={r}
                  view={view}
                  customCols={customCols}
                  now={now}
                  canEdit={canEdit}
                  picked={picked.has(r.rec.id)}
                  onPick={toggle}
                />
              ))}
            </tbody>
          </table>
        )}
        {data && rows.length > 0 && shown.length === 0 ? (
          <p className="nm-muted units-page__msg">{tr('Хайлтад тохирох машин алга.')}</p>
        ) : null}
      </div>

      {data && shown.length > 0 ? (
        <div className="units-page__foot nm-muted">
          {chosen.length > 0 ? (
            <span className="units-page__picked">
              <b role="status">{tr('{0} машин сонгосон', chosen.length)}</b>
              <button
                type="button"
                className="nm-btn nm-btn--primary nm-btn--sm"
                disabled={chosen.length > MAX_TAG_UNITS}
                title={chosen.length > MAX_TAG_UNITS ? tr('Нэг удаад {0} машин хүртэл', MAX_TAG_UNITS) : undefined}
                onClick={() => {
                  setTagging(true);
                }}
              >
                {tr('Шошго өгөх')}
              </button>
              <button
                type="button"
                className="nm-btn nm-btn--ghost nm-btn--sm"
                onClick={() => {
                  setPicked(new Set());
                }}
              >
                {tr('Сонголтыг болих')}
              </button>
            </span>
          ) : (
            <span className="nm-num">
              {tr('{0}-аас {1}–{2}', shown.length, current * PAGE_SIZE + 1, current * PAGE_SIZE + slice.length)}
            </span>
          )}
          {chosen.length === 0 && live && LIVE_LABEL[live] ? (
            <span className={live === 'live' ? 'units-page__live is-live' : 'units-page__live'}>
              {LIVE_LABEL[live]}
            </span>
          ) : null}
          {pages > 1 ? (
            <span className="units-page__pager">
              <button
                type="button"
                className="nm-btn nm-btn--secondary nm-btn--sm"
                disabled={current === 0}
                onClick={() => {
                  setPage(current - 1);
                }}
              >
                {tr('Өмнөх')}
              </button>
              <button
                type="button"
                className="nm-btn nm-btn--secondary nm-btn--sm"
                disabled={current >= pages - 1}
                onClick={() => {
                  setPage(current + 1);
                }}
              >
                {tr('Дараах')}
              </button>
            </span>
          ) : null}
        </div>
      ) : null}
      {tagging && chosen.length > 0 && (
        <TagUnits
          units={chosen}
          known={tags}
          onClose={() => {
            setTagging(false);
          }}
          onDone={retagged}
        />
      )}
    </div>
  );
}

function Row({
  r,
  view,
  customCols,
  now,
  canEdit,
  picked,
  onPick,
}: {
  r: UnitRow;
  view: 'type' | 'status';
  customCols: FieldDef[];
  now: number;
  canEdit: boolean;
  picked: boolean;
  onPick: (id: string) => void;
}) {
  const { rec } = r;
  const glyph = r.status;
  const makeModel = [rec.make, rec.model].filter(Boolean).join(' ');
  return (
    <tr aria-selected={picked || undefined}>
      {canEdit && (
        <td className="is-check">
          <label className="units-page__check">
            <input
              type="checkbox"
              checked={picked}
              aria-label={tr('«{0}» машиныг сонгох', rec.name)}
              onChange={() => {
                onPick(rec.id);
              }}
            />
          </label>
        </td>
      )}
      <td className="c-main">
        <span className="nm-cellmain">
          {view === 'type' ? (
            <UnitBadge icon={iconOf(rec)} color={rec.color} status={glyph} course={r.course} size="sm" />
          ) : null}
          <span>
            {canEdit ? (
              <Link href={`/units/${rec.id}`} className="units-page__name">
                {rec.name}
              </Link>
            ) : (
              rec.name
            )}
            {rec.plate_number && rec.plate_number !== rec.name ? (
              <small className="nm-num">{rec.plate_number}</small>
            ) : null}
            {rec.tags && rec.tags.length > 0 && (
              <span className="nm-tags units-page__tags">
                {rec.tags.map((x) => (
                  <span className="nm-tag" key={x}>
                    {x}
                  </span>
                ))}
              </span>
            )}
          </span>
        </span>
      </td>
      <td className="c-line">
        <span className="nm-status">
          <StatusGlyph status={glyph} course={r.course} />
          {UNIT_STATUS_LABEL[r.status]}
        </span>
      </td>
      <td className="c-extra">{makeModel || <span className="nm-muted">—</span>}</td>
      <td className="is-num c-extra">{rec.year ?? <span className="nm-muted">—</span>}</td>
      <td className="c-extra">
        {rec.fuel_type ? (FUEL_LABEL[rec.fuel_type] ?? rec.fuel_type) : <span className="nm-muted">—</span>}
      </td>
      {customCols.map((f) => {
        const v = formatCustom(f, rec.custom_fields?.[f.key]);
        return (
          <td key={f.key} className="c-extra">
            {v === '—' ? <span className="nm-muted">—</span> : v}
          </td>
        );
      })}
      <td className="is-num c-side" title={r.lastSeen ? dateTime(r.lastSeen, userZone()) : undefined}>
        {r.lastSeen ? formatAge(r.lastSeen, now) : <span className="nm-muted">—</span>}
      </td>
      <td className="c-line">
        {/* Газрын зурагт байхгүй (төлөвгүй) машины замыг ч эндээс нээнэ. */}
        <Link href={mapLink(rec.id, 'track')} className="units-page__track">
          {tr('Явсан зам')}
        </Link>
        <Link href={`/units/${rec.id}/messages`} className="units-page__track units-page__msgs">
          {tr('Мессеж')}
        </Link>
      </td>
    </tr>
  );
}
