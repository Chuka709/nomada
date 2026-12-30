'use client';

// Анхааруулгын төв (дизайн систем: ScreenAlerts): зүүн талд жагсаалт, баруун талд дэлгэрэнгүй. Нээлттэй хуудсанд шинэ
// анхааруулга өөрөө нэмэгдэнэ; хүлээн авах, хариуцуулах, тайлбар бичих нь `geofences.edit` эрхтэй хүнд.
import { t as tr } from '@/i18n/t';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { canEditGeofences, GeofencesError } from '@/geofences/geofence-api';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { toLogin } from '@/shell/to-login';
import { UnitBadge } from '@/ui/UnitBadge';
import { type TenantBlock, TenantBlockedError } from '@/units/load-states';
import { defaultIcon } from '@/units/unit-info';
import { AlertDetailPane } from './AlertDetailPane';
import { announceHandled, ARRIVED } from './alert-events';
import {
  appendPage,
  lengthText,
  mergeFirstPage,
  type Period,
  PERIODS,
  periodStart,
  sensorsText,
  speedText,
  whenText,
} from './alert-list';
import { acknowledgeAlerts, type Alert, type AlertQuery, listAlerts, type StatusFilter } from './alerts-api';
import { SEVERITY_LABEL } from './rule-form';
import { listRules } from './rules-api';

const REFRESH_MS = 30_000;
/** API-ийн нэг хүсэлтийн хязгаар. */
const MAX_SELECTED = 200;
const TABS: { key: StatusFilter; label: string }[] = [
  { key: 'new', label: tr('Шинэ#олон') },
  { key: 'acknowledged', label: tr('Хүлээн авсан') },
  { key: 'all', label: tr('Бүгд') },
];
const EMPTY: Record<StatusFilter, string> = {
  new: tr('Хүлээн аваагүй анхааруулга алга'),
  acknowledged: tr('Хүлээн авсан анхааруулга алга'),
  all: tr('Анхааруулга алга'),
};

interface Filter {
  status: StatusFilter;
  severity: Alert['severity'] | '';
  rule: string;
  period: Period;
}
const toQuery = (f: Filter): AlertQuery => ({
  status: f.status,
  severity: f.severity || undefined,
  rule_id: f.rule || undefined,
  from: periodStart(f.period, Date.now()),
  limit: 50,
});

type Load = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready' };

export default function AlertCentre({ selected }: { selected: string | null }) {
  const router = useRouter();
  const [filter, setFilter] = useState<Filter>({ status: 'new', severity: '', rule: '', period: 'week' });
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [block, setBlock] = useState<TenantBlock | null>(null);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [rules, setRules] = useState<{ id: string; name: string }[]>([]);
  const [canAct, setCanAct] = useState(false);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; bad?: boolean } | null>(null);
  // Шүүлтүүр солигдсоны дараа ирсэн хуучин хариуг хаяна.
  const generation = useRef(0);
  const now = new Date();

  const handle = useCallback((err: unknown): string => {
    if (err instanceof TenantBlockedError) {
      setBlock(err.block);
      return '';
    }
    if (err instanceof GeofencesError) {
      if (err.status === 401) toLogin();
      return err.message;
    }
    return tr('Алдаа гарлаа. Дахин оролдоно уу');
  }, []);

  /** `quiet` — ард нь шинэчлэхэд: алдаа гарвал одоогийн жагсаалт хэвээр. */
  const refresh = useCallback(
    async (quiet: boolean) => {
      const gen = generation.current;
      try {
        const page = await listAlerts(toQuery(filter));
        if (gen !== generation.current) return;
        setAlerts((old) => {
          const next = mergeFirstPage(old, page);
          // «Цааш»-аар ачаалсан мөр үлдсэн бол тэдний cursor хүчинтэй хэвээр.
          if (next.length === page.data.length) setCursor(page.next_cursor);
          return next;
        });
        setLoad({ state: 'ready' });
      } catch (err) {
        if (gen !== generation.current) return;
        const message = handle(err);
        if (!quiet) setLoad({ state: 'error', message });
      }
    },
    [filter, handle],
  );

  useEffect(() => {
    generation.current += 1;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- шүүлтүүр солигдоход хуучин жагсаалт үлдэхгүй
    setAlerts([]);
    setCursor(null);
    setChecked(new Set());
    setLoad({ state: 'loading' });
    void refresh(false);
    const quietly = () => void refresh(true);
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') quietly();
    }, REFRESH_MS);
    window.addEventListener(ARRIVED, quietly);
    return () => {
      clearInterval(timer);
      window.removeEventListener(ARRIVED, quietly);
    };
  }, [refresh]);
  useEffect(() => {
    void canEditGeofences().then(setCanAct);
    listRules().then(
      ({ data }) => {
        setRules(data);
      },
      () => undefined,
    ); // шүүлтүүр л дутуу болно
  }, []);

  const more = async () => {
    if (cursor === null) return;
    const gen = generation.current;
    setBusy(true);
    try {
      const page = await listAlerts({ ...toQuery(filter), after: cursor });
      if (gen === generation.current) {
        setAlerts((old) => appendPage(old, page));
        setCursor(page.next_cursor);
      }
    } catch (err) {
      setNotice({ text: handle(err), bad: true });
    }
    setBusy(false);
  };

  const acknowledged = (ids: string[]) => {
    announceHandled(ids);
    setChecked(new Set());
    void refresh(true);
  };
  const acknowledge = async (ids: string[]) => {
    setBusy(true);
    setNotice(null);
    try {
      const done = await acknowledgeAlerts(ids);
      setNotice({
        text:
          done.length === ids.length
            ? tr('{0} анхааруулга хүлээн авлаа', String(done.length))
            : tr('{0} анхааруулга хүлээн авлаа. Бусдыг нь өөр хүн аль хэдийн хүлээн авсан', String(done.length)),
      });
      acknowledged(ids);
    } catch (err) {
      setNotice({ text: handle(err), bad: true });
    }
    setBusy(false);
  };

  const patch = (p: Partial<Filter>) => {
    setNotice(null);
    setFilter((f) => ({ ...f, ...p }));
  };
  const open = (id: string | null) => {
    router.replace(id === null ? '/alerts' : `/alerts?id=${id}`, { scroll: false });
  };

  if (block) return <TenantBlockedNotice block={block} />;

  const pending = alerts.filter((a) => a.acknowledged_at === null).slice(0, MAX_SELECTED);
  const chosen = pending.filter((a) => checked.has(a.id));
  return (
    <div className={selected ? 'al has-detail' : 'al'}>
      <section className="al-inbox" aria-label={tr('Анхааруулгууд')}>
        <h1 className="nm-sr">{tr('Анхааруулга')}</h1>
        <div className="al-inbox__head">
          <div className="nm-segmented" role="group" aria-label={tr('Төлөв')}>
            {TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                aria-pressed={filter.status === t.key}
                onClick={() => {
                  patch({ status: t.key });
                }}
              >
                {t.label}
              </button>
            ))}
          </div>
          <Link className="nm-btn nm-btn--ghost nm-btn--sm" href="/settings/alert-rules">
            {tr('Дүрмүүд')}
          </Link>
          <div className="al-filters">
            <select
              className="nm-select"
              aria-label={tr('Дүрэм')}
              value={filter.rule}
              onChange={(e) => {
                patch({ rule: e.target.value });
              }}
            >
              <option value="">{tr('Бүх дүрэм')}</option>
              {rules.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
            <select
              className="nm-select"
              aria-label={tr('Түвшин')}
              value={filter.severity}
              onChange={(e) => {
                patch({ severity: e.target.value as Filter['severity'] });
              }}
            >
              <option value="">{tr('Бүх түвшин')}</option>
              {(['critical', 'warning', 'info'] as const).map((s) => (
                <option key={s} value={s}>
                  {SEVERITY_LABEL[s]}
                </option>
              ))}
            </select>
            <select
              className="nm-select"
              aria-label={tr('Хугацаа')}
              value={filter.period}
              onChange={(e) => {
                patch({ period: e.target.value as Period });
              }}
            >
              {PERIODS.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        {canAct && pending.length > 0 && (
          <div className="al-bulk">
            <label>
              <input
                type="checkbox"
                className="nm-check"
                checked={chosen.length === pending.length}
                ref={(el) => {
                  if (el) el.indeterminate = chosen.length > 0 && chosen.length < pending.length;
                }}
                onChange={(e) => {
                  setChecked(new Set(e.target.checked ? pending.map((a) => a.id) : []));
                }}
              />
              {chosen.length > 0 ? tr('{0} сонгосон', String(chosen.length)) : tr('Бүгдийг сонгох')}
            </label>
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm"
              disabled={busy || chosen.length === 0}
              onClick={() => void acknowledge(chosen.map((a) => a.id))}
            >
              {tr('Хүлээн авах')}
            </button>
          </div>
        )}
        <p className={`al-notice${notice?.bad ? ' is-bad' : ''}`} role="status" aria-live="polite">
          {notice?.text}
        </p>
        <div className="al-scroll">
          {load.state === 'loading' && <p className="nm-muted al-loading">{tr('Ачаалж байна…')}</p>}
          {load.state === 'error' && (
            <div className="nm-empty" role="alert">
              <p>{load.message}</p>
              <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" onClick={() => void refresh(false)}>
                {tr('Дахин оролдох')}
              </button>
            </div>
          )}
          {load.state === 'ready' && alerts.length === 0 && (
            <div className="nm-empty">
              <p className="nm-strong">{EMPTY[filter.status]}</p>
              <p className="nm-muted">
                {filter.severity || filter.rule
                  ? tr('Шүүлтүүрээ өөрчилж үзнэ үү.')
                  : tr('Асаалттай дүрмийн нөхцөл биелэхэд энд гарч ирнэ.')}
              </p>
            </div>
          )}
          <ol className="al-list">
            {alerts.map((a) => (
              <li key={a.id} className={a.acknowledged_at ? 'is-read' : undefined} data-current={a.id === selected}>
                {canAct &&
                  (a.acknowledged_at === null ? (
                    <input
                      type="checkbox"
                      className="nm-check"
                      aria-label={tr('{0}, {1} сонгох', a.rule_name, a.unit.name)}
                      checked={checked.has(a.id)}
                      onChange={(e) => {
                        const next = new Set(checked);
                        if (e.target.checked) next.add(a.id);
                        else next.delete(a.id);
                        setChecked(next);
                      }}
                    />
                  ) : (
                    <span />
                  ))}
                <button
                  type="button"
                  aria-current={a.id === selected ? 'true' : undefined}
                  onClick={() => {
                    open(a.id);
                  }}
                >
                  <span className={`al-bar is-${a.severity}`}>
                    <span className="nm-sr">{SEVERITY_LABEL[a.severity]}:</span>
                  </span>
                  <span className="al-item">
                    <span className="al-item__title">{a.rule_name}</span>
                    <span className="al-item__who">
                      <UnitBadge icon={a.unit.icon ?? defaultIcon(a.unit.type)} color={a.unit.color} size="sm" />
                      {a.unit.name}
                    </span>
                    {a.message && <span className="nm-num">{a.message}</span>}
                    <span className="nm-muted nm-num">
                      {[
                        !a.message && sensorsText(a),
                        !a.route_id && lengthText(a),
                        speedText(a),
                        a.recomputed ? tr('дахин тооцсон') : a.late ? tr('хожуу мэдсэн') : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                  <span className="al-item__time nm-num">
                    <time dateTime={a.fired_at}>{whenText(a.fired_at, now)}</time>
                    {a.acknowledged_at && <span className="al-ack">{tr('Хүлээн авсан')}</span>}
                    {a.assignee && <span>{a.assignee.name}</span>}
                  </span>
                </button>
              </li>
            ))}
          </ol>
          {cursor !== null && (
            <button
              type="button"
              className="nm-btn nm-btn--ghost nm-btn--sm al-more"
              disabled={busy}
              onClick={() => void more()}
            >
              {tr('Цааш ачаалах')}
            </button>
          )}
        </div>
      </section>
      {selected ? (
        <AlertDetailPane
          key={selected}
          id={selected}
          onClose={() => {
            open(null);
          }}
          onChanged={() => void refresh(true)}
          onAcknowledged={acknowledged}
          onError={handle}
        />
      ) : (
        <section className="al-detail al-detail--none" aria-label={tr('Дэлгэрэнгүй')}>
          <p className="nm-muted">{tr('Жагсаалтаас анхааруулга сонгоно уу')}</p>
        </section>
      )}
    </div>
  );
}
