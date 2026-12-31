'use client';
// Газрын зургийн хажуугийн машины жагсаалт (M01, дизайн: ScreenMonitoring .side). Шүүлт газрын зурагт ч үйлчилнэ
// (`onFilter`). Зөвхөн харагдах мөр DOM-д байна — 20k машинд ч хөнгөн.
import { t } from '@/i18n/t';
import { type ReactNode, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { COMPARE_COLORS, MAX_COMPARE, type Pick } from '@/track/compare';
import { MAX_MULTI } from '@/multi/multi';
import { StatusGlyph, UnitBadge } from '@/ui/UnitBadge';
import { UNIT_STATUS_LABEL } from '@/ui/unit-visuals';
import { speedText } from '@/ui/units';
import { buildTree, type Group, listGroups, subtreeOf } from './groups-api';
import { filterSide, SIDE_FILTERS, type SideFilter, type SideRow, sideUnits, visibleRange } from './sidebar';
import { activeTag, countTags } from './tags';
import { iconOf } from './unit-info';
import { isLive, lastSeenMs } from './unit-state';
import type { UnitsView } from './units-layer';
import { formatAge } from './units-list';
import type { UnitsStore } from './units-store';

/** app.css `.side__list .nm-unit-row`-ийн өндөр. */
const ROW_PX = 48;
/** Бодит цагийн шинэчлэлд жагсаалтыг үүнээс ойр дахин тооцохгүй. */
const REFRESH_MS = 1000;

const FILTER_LABEL: Record<SideFilter, string> = {
  all: t('Бүгд'),
  moving: UNIT_STATUS_LABEL.moving,
  idle: UNIT_STATUS_LABEL.idle,
  stopped: UNIT_STATUS_LABEL.stopped,
  no_gps: UNIT_STATUS_LABEL.no_gps,
  offline: UNIT_STATUS_LABEL.offline,
};

const ORDER_KEY = 'nomada.map.attention';
function savedOrder(): boolean {
  try {
    return window.localStorage.getItem(ORDER_KEY) === '1';
  } catch {
    return false;
  }
}

/** Store-ийн төлөвүүд, `REFRESH_MS` тутамд нэгээс олонгүй. */
function useThrottledUnits(store: UnitsStore) {
  const [units, setUnits] = useState(() => store.getState().units);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = 0;
    const flush = (): void => {
      timer = undefined;
      last = Date.now();
      setUnits(store.getState().units);
    };
    const schedule = (): void => {
      timer ??= setTimeout(flush, Math.max(0, last + REFRESH_MS - Date.now()));
    };
    const unsubscribe = store.subscribe(schedule);
    schedule();
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [store]);
  return units;
}

export default function UnitSidebar({
  store,
  view,
  infoFailed,
  selected,
  picks,
  multi = false,
  top,
  onSelect,
  onCompare,
  onFilter,
  onClose,
}: {
  store: UnitsStore;
  view: UnitsView;
  infoFailed: boolean;
  selected: string | null;
  /** Зам харьцуулах эсвэл зэрэг харахад сонгосон машинууд; `null` — ердийн горим. */
  picks: readonly Pick[] | null;
  /** «Зэрэг харах» хуудас: үргэлж сонгох горимтой, машин бүр өнгөгүй. */
  multi?: boolean;
  /** Жагсаалтын дээр (эхлэх алхам). */
  top?: ReactNode;
  /** Машин сонгох; харьцуулах горимд — нэмэх/хасах. */
  onSelect: (unitId: string) => void;
  onCompare?: (on: boolean) => void;
  /** Газрын зурагт үлдэх машинууд; `null` — шүүлтгүй. Тогтвортой функц байна. */
  onFilter: (ids: ReadonlySet<string> | null) => void;
  onClose: () => void;
}) {
  const id = useId();
  const info = useStore(store, (s) => s.info);
  const ready = useStore(store, (s) => s.infoReady);
  const states = useThrottledUnits(store);
  const [text, setText] = useState('');
  // Олон машинтай үед бичих нь жагсаалтын тооцоог хүлээхгүй.
  const query = useDeferredValue(text);
  const [status, setStatus] = useState<SideFilter>('all');
  const [attention, setAttention] = useState(savedOrder);
  const [group, setGroup] = useState('');
  const [tagChoice, setTag] = useState('');
  const [groups, setGroups] = useState<Group[]>([]);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;
    listGroups().then(
      (g) => {
        if (!cancelled) setGroups(g);
      },
      (err: unknown) => {
        // Бүлгийн шүүлтүүр л харагдахгүй.
        console.warn('Машины бүлэг ачаалагдсангүй:', err);
      },
    );
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 30_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  const units = useMemo(() => sideUnits(info.values()), [info]);
  const tags = useMemo(() => countTags(units.map((u) => u.info)), [units]);
  const tag = activeTag(tags, tagChoice);
  const tree = useMemo(() => buildTree(groups), [groups]);
  const inGroups = useMemo(() => (group ? subtreeOf(groups, group) : null), [groups, group]);
  const { rows, counts } = useMemo(
    () => filterSide(units, states, { text: query, groups: inGroups, tag, status, attention }),
    [units, states, query, inGroups, tag, status, attention],
  );
  const filtered = query.trim() !== '' || group !== '' || tag !== '' || status !== 'all';
  useEffect(() => {
    onFilter(filtered ? new Set(rows.map((r) => r.info.id)) : null);
  }, [filtered, rows, onFilter]);
  // Жагсаалт хаагдахад газрын зураг бүх машинаа буцааж харуулна — далд шүүлт үлдэхгүй.
  useEffect(
    () => () => {
      onFilter(null);
    },
    [onFilter],
  );

  const max = multi ? MAX_MULTI : MAX_COMPARE;
  const list = useRef<HTMLDivElement>(null);
  const [port, setPort] = useState({ top: 0, height: 800 });
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setPort((p) => ({ ...p, height: el.clientHeight }));
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, []);
  // Шүүлт өөрчлөгдөхөд эхнээс нь.
  const toTop = (): void => {
    if (list.current) list.current.scrollTop = 0;
    setPort((p) => ({ ...p, top: 0 }));
  };
  const [start, end] = visibleRange(port.top, port.height, ROW_PX, rows.length);

  return (
    <aside className="side" aria-label={t('Машинууд')}>
      {top}
      <div className="side__head">
        <div className="side__search">
          <div className="nm-search">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" />
              <path d="m10.5 10.5 3 3" strokeLinecap="round" />
            </svg>
            <input
              type="search"
              className="nm-input"
              placeholder={t('Нэр, улсын дугаар, шошго')}
              aria-label={t('Машин хайх')}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                toTop();
              }}
            />
          </div>
          <button
            type="button"
            className="nm-btn nm-btn--ghost nm-btn--icon"
            aria-label={t('Жагсаалтыг хаах')}
            onClick={onClose}
          >
            <svg
              viewBox="0 0 16 16"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              aria-hidden="true"
            >
              <path d="M10 3 5 8l5 5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>
        <div className="nm-statusfilter" role="group" aria-label={t('Төлөвөөр шүүх')}>
          {SIDE_FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={status === f}
              title={f === 'offline' ? t('Огт холбогдоогүй машин орсон') : undefined}
              onClick={() => {
                setStatus(f);
                toTop();
              }}
            >
              <b>
                {f !== 'all' && <StatusGlyph status={f} />}
                {counts[f]}
              </b>
              <span>{FILTER_LABEL[f]}</span>
            </button>
          ))}
        </div>
        <div className="side__selects">
          <select
            className="nm-select"
            aria-label={t('Эрэмбэ')}
            value={attention ? '1' : ''}
            onChange={(e) => {
              const on = e.target.value === '1';
              setAttention(on);
              try {
                window.localStorage.setItem(ORDER_KEY, on ? '1' : '');
              } catch {
                // Хадгалах боломжгүй хөтөч: хуудас хаах хүртэл үйлчилнэ.
              }
              toTop();
            }}
          >
            <option value="">{t('Нэрээр')}</option>
            <option value="1">{t('Анхаарах нь эхэнд')}</option>
          </select>
          {tree.length > 0 && (
            <div>
              <label className="nm-sr" htmlFor={`${id}-g`}>
                {t('Бүлэг')}
              </label>
              <select
                id={`${id}-g`}
                className="nm-select"
                value={group}
                onChange={(e) => {
                  setGroup(e.target.value);
                  toTop();
                }}
              >
                <option value="">{t('Бүх бүлэг')}</option>
                {tree.map(({ group: g, depth }) => (
                  <option key={g.id} value={g.id}>
                    {'\u00a0\u00a0'.repeat(depth)}
                    {g.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {tags.length > 0 && (
            <div>
              <label className="nm-sr" htmlFor={`${id}-t`}>
                {t('Шошго')}
              </label>
              <select
                id={`${id}-t`}
                className="nm-select"
                value={tag}
                onChange={(e) => {
                  setTag(e.target.value);
                  toTop();
                }}
              >
                <option value="">{t('Бүх шошго')}</option>
                {tags.map((c) => (
                  <option key={c.tag} value={c.tag}>
                    {c.tag} ({c.units})
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        <div className="side__compare">
          {onCompare && (
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm"
              aria-pressed={picks !== null}
              onClick={() => {
                onCompare(picks === null);
              }}
            >
              {picks ? t('Харьцуулалтыг дуусгах') : t('Зам харьцуулах')}
            </button>
          )}
          {picks && (
            <>
              <span className="nm-muted" role="status">
                {t('{0}/{1} машин', picks.length, max)}
              </span>
              <button
                type="button"
                className="nm-btn nm-btn--primary nm-btn--sm side__tomap"
                disabled={picks.length === 0}
                onClick={onClose}
              >
                {t('Зураг дээр харах')}
              </button>
            </>
          )}
        </div>
      </div>
      <div
        className="side__list"
        ref={list}
        onScroll={(e) => {
          const top = e.currentTarget.scrollTop;
          setPort((p) => ({ ...p, top }));
        }}
      >
        {rows.length === 0 ? (
          <p className="nm-muted side__empty" role="status">
            {infoFailed
              ? t('Машины бүртгэл ачаалагдсангүй. Хуудсаа дахин ачаална уу.')
              : !ready
                ? t('Ачаалж байна…')
                : info.size === 0
                  ? t('Танд харах эрхтэй машин алга байна.')
                  : t('Хайлтад тохирох машин алга.')}
          </p>
        ) : (
          <ul
            className="nm-unit-list"
            data-view={view}
            style={{ paddingTop: start * ROW_PX, paddingBottom: (rows.length - end) * ROW_PX }}
          >
            {rows.slice(start, end).map((r, i) => (
              <li key={r.info.id} aria-setsize={rows.length} aria-posinset={start + i + 1}>
                <Row
                  r={r}
                  view={view}
                  now={now}
                  selected={r.info.id === selected}
                  pick={
                    picks ? (picks.find((p) => p.id === r.info.id) ?? (picks.length < max ? 'free' : 'full')) : null
                  }
                  onSelect={onSelect}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}

function Row({
  r,
  view,
  now,
  selected,
  pick,
  onSelect,
}: {
  r: SideRow;
  view: UnitsView;
  now: number;
  selected: boolean;
  /** Харьцуулах горим: сонгосон, сонгож болох, дүүрсэн; `null` — ердийн горим. */
  pick: Pick | 'free' | 'full' | null;
  onSelect: (unitId: string) => void;
}) {
  const { info, state, status } = r;
  const course = state?.position?.course_deg ?? 0;
  const picked = pick !== null && typeof pick === 'object' ? pick : null;
  const live = isLive(status);
  const seen = state ? lastSeenMs(state) : null;
  return (
    <button
      type="button"
      className="nm-unit-row"
      aria-current={selected || undefined}
      role={pick ? 'checkbox' : undefined}
      aria-checked={pick ? picked !== null : undefined}
      disabled={pick === 'full'}
      onClick={() => {
        onSelect(info.id);
      }}
    >
      {pick ? (
        <span
          className="side__pick"
          style={picked ? { background: COMPARE_COLORS[picked.slot] ?? 'var(--brand)' } : undefined}
        >
          {picked && (
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="m4 8.5 2.5 2.5L12 5.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
        </span>
      ) : view === 'type' ? (
        <UnitBadge icon={iconOf(info)} color={info.color} status={status} course={course} />
      ) : (
        <StatusGlyph status={status} course={course} />
      )}
      <span className="side__text">
        <span className="nm-unit-row__name">{info.name}</span>
        <span className="nm-unit-row__meta">
          {info.plate_number && info.plate_number !== info.name ? `${info.plate_number} · ` : ''}
          {UNIT_STATUS_LABEL[status]}
        </span>
      </span>
      <span className="nm-unit-row__value">
        {live ? speedText(state?.position?.speed_kmh ?? 0) : '—'}
        <small>{formatAge(seen, now)}</small>
      </span>
    </button>
  );
}
