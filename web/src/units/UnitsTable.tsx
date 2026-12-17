'use client';
// Машинуудын жагсаалт (дизайн систем: ScreenUnits). Бүртгэл + сүүлийн төлөв + нэмэлт талбар нэг удаа ачаалагдана;
// хайлт, төлөвийн шүүлтүүр, хуудаслалт клиент талд. «Төрөл» харагдац — машины өнгө/icon, «Төлөв» — зөвхөн тэмдэг.
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { toLogin } from '@/shell/to-login';
import { StatusGlyph, UnitBadge } from '@/ui/UnitBadge';
import { UNIT_STATUS_LABEL } from '@/ui/unit-visuals';
import { AuthRequiredError, loadAllStates, type TenantBlock, TenantBlockedError } from './load-states';
import { LIST_COLUMNS as MAX_CUSTOM_COLUMNS } from './unit-fields-api';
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

const PAGE_SIZE = 50;
/** Нэмэлт талбараас хүснэгтэд харуулах багана (дарааллаар эхнийх нь). Бусад нь машины хуудсанд. */
const FILTER_LABEL: Record<StatusFilter, string> = {
  all: 'Бүгд',
  moving: UNIT_STATUS_LABEL.moving,
  stopped: UNIT_STATUS_LABEL.stopped,
  offline: UNIT_STATUS_LABEL.offline,
  never: UNIT_STATUS_LABEL.never,
};

type Loaded = { rows: UnitRow[]; fields: FieldDef[]; at: number };

export default function UnitsTable() {
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<TenantBlock | null>(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [view, setView] = useState<'type' | 'status'>('type');
  const [page, setPage] = useState(0);
  const [canEdit, setCanEdit] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void canConfigureUnits().then((ok) => {
      if (!cancelled) setCanEdit(ok);
    });
    Promise.all([loadUnitRows(RECORD_FIELDS, UnitRecord), loadAllStates(), loadFieldDefs()])
      .then(([records, { states }, fields]) => {
        if (cancelled) return;
        setData({ rows: sortRows(buildRows(records, states)), fields, at: Date.now() });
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
        setError(err instanceof Error ? err.message : 'Машинуудыг ачаалж чадсангүй');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const counts = useMemo(() => countByStatus(data?.rows ?? []), [data]);
  const shown = useMemo(() => filterRows(data?.rows ?? [], q, status), [data, q, status]);
  const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const slice = shown.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);
  const customCols = (data?.fields ?? []).slice(0, MAX_CUSTOM_COLUMNS);

  if (blocked) return <TenantBlockedNotice block={blocked} />;

  return (
    <div className="units-page">
      <div className="nm-pagehead">
        <h1>
          Машинууд{' '}
          {data ? (
            <span className="nm-muted nm-num units-page__total">{data.rows.length.toLocaleString('mn-MN')}</span>
          ) : null}
        </h1>
        {canEdit ? (
          <div className="units-page__actions">
            <Link href="/settings/unit-fields" className="nm-btn nm-btn--secondary">
              Нэмэлт талбар
            </Link>
            <Link href="/units/new" className="nm-btn nm-btn--primary">
              Машин бүртгэх
            </Link>
          </div>
        ) : null}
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
            placeholder="Нэр, улсын дугаар, марк, загвар"
            aria-label="Машин хайх"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(0);
            }}
          />
        </div>
        <div className="nm-segmented" role="group" aria-label="Төлөвөөр шүүх">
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
        <div className="nm-viewswitch" role="group" aria-label="Машиныг харуулах">
          <button
            type="button"
            aria-pressed={view === 'status'}
            onClick={() => {
              setView('status');
            }}
          >
            <StatusGlyph status="moving" course={45} />
            Төлөв
          </button>
          <button
            type="button"
            aria-pressed={view === 'type'}
            onClick={() => {
              setView('type');
            }}
          >
            <UnitBadge icon="truck" color="silver" size="sm" />
            Төрөл
          </button>
        </div>
      </div>

      <div className="units-page__table">
        {error ? (
          <div className="nm-notice nm-notice--danger units-page__msg" role="alert">
            <div>
              <div className="nm-notice__title">Машинуудыг ачаалж чадсангүй</div>
              {error}
            </div>
          </div>
        ) : !data ? (
          <p className="nm-muted units-page__msg" role="status">
            Ачаалж байна…
          </p>
        ) : data.rows.length === 0 ? (
          <p className="nm-muted units-page__msg">Танд харах эрхтэй машин алга байна.</p>
        ) : (
          <table className="nm-table" aria-label="Машинууд">
            <thead>
              <tr>
                <th scope="col">Машин</th>
                <th scope="col">Төлөв</th>
                <th scope="col">Марк, загвар</th>
                <th scope="col" className="is-num">
                  Он
                </th>
                <th scope="col">Түлш</th>
                {customCols.map((f) => (
                  <th scope="col" key={f.key}>
                    {f.label}
                  </th>
                ))}
                <th scope="col" className="is-num">
                  Сүүлийн мессеж
                </th>
              </tr>
            </thead>
            <tbody>
              {slice.map((r) => (
                <Row key={r.rec.id} r={r} view={view} customCols={customCols} now={data.at} canEdit={canEdit} />
              ))}
            </tbody>
          </table>
        )}
        {data && data.rows.length > 0 && shown.length === 0 ? (
          <p className="nm-muted units-page__msg">Хайлтад тохирох машин алга.</p>
        ) : null}
      </div>

      {data && shown.length > 0 ? (
        <div className="units-page__foot nm-muted">
          <span className="nm-num">
            {shown.length}-аас {current * PAGE_SIZE + 1}–{current * PAGE_SIZE + slice.length}
          </span>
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
                Өмнөх
              </button>
              <button
                type="button"
                className="nm-btn nm-btn--secondary nm-btn--sm"
                disabled={current >= pages - 1}
                onClick={() => {
                  setPage(current + 1);
                }}
              >
                Дараах
              </button>
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Row({
  r,
  view,
  customCols,
  now,
  canEdit,
}: {
  r: UnitRow;
  view: 'type' | 'status';
  customCols: FieldDef[];
  now: number;
  canEdit: boolean;
}) {
  const { rec } = r;
  const glyph = r.status;
  const makeModel = [rec.make, rec.model].filter(Boolean).join(' ');
  return (
    <tr>
      <td>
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
            {rec.plate_number ? <small className="nm-num">{rec.plate_number}</small> : null}
          </span>
        </span>
      </td>
      <td>
        <span className="nm-status">
          <StatusGlyph status={glyph} course={r.course} />
          {UNIT_STATUS_LABEL[r.status]}
        </span>
      </td>
      <td>{makeModel || <span className="nm-muted">—</span>}</td>
      <td className="is-num">{rec.year ?? <span className="nm-muted">—</span>}</td>
      <td>{rec.fuel_type ? (FUEL_LABEL[rec.fuel_type] ?? rec.fuel_type) : <span className="nm-muted">—</span>}</td>
      {customCols.map((f) => {
        const v = formatCustom(f, rec.custom_fields?.[f.key]);
        return <td key={f.key}>{v === '—' ? <span className="nm-muted">—</span> : v}</td>;
      })}
      <td className="is-num" title={r.lastSeen ? new Date(r.lastSeen).toLocaleString('mn-MN') : undefined}>
        {r.lastSeen ? formatAge(r.lastSeen, now) : <span className="nm-muted">—</span>}
      </td>
    </tr>
  );
}
