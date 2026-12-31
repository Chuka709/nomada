'use client';

// Анхааруулгын төв (дизайн систем: ScreenAlerts): зүүн талд жагсаалт, баруун талд дэлгэрэнгүй. Нээлттэй хуудсанд шинэ
// анхааруулга өөрөө нэмэгдэнэ; хүлээн авах, хариуцуулах, тайлбар бичих нь `geofences.edit` эрхтэй хүнд.
import { t as tr } from '@/i18n/t';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAddresses } from '@/addresses/use-addresses';
import { canEditGeofences, GeofencesError } from '@/geofences/geofence-api';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { toLogin } from '@/shell/to-login';
import { type TenantBlock, TenantBlockedError } from '@/units/load-states';
import { AlertDetailPane } from './AlertDetailPane';
import { AlertRow } from './AlertRow';
import { type AlertGroup, groupMembers, listAlertGroups } from './alert-groups-api';
import { announceHandled, ARRIVED } from './alert-events';
import { appendPage, groupKey, mergeFirstPage, type Period, PERIODS, periodStart } from './alert-list';
import { acknowledgeAlerts, type Alert, type AlertQuery, countAlerts, type StatusFilter } from './alerts-api';
import { SEVERITY_LABEL } from './rule-form';
import { listRules } from './rules-api';

const REFRESH_MS = 30_000;
/** API-ийн нэг хүсэлтийн хязгаар. */
const MAX_ACKNOWLEDGE = 200;
const COUNT_CAP = 100;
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
  mine: boolean;
}
const START: Filter = { status: 'new', severity: '', rule: '', period: 'week', mine: false };
/** Хэн нэг нь хүлээн авсны дараа ч оноож болдог: «Шинэ»-ээр хязгаарлавал тэр нь харагдахгүй. */
const MINE: Filter = { ...START, status: 'all', period: 'all', mine: true };
const toQuery = (f: Filter): AlertQuery => ({
  status: f.status,
  severity: f.severity || undefined,
  rule_id: f.rule || undefined,
  from: periodStart(f.period, Date.now()),
  assignee: f.mine ? 'me' : undefined,
  limit: 50,
});

type Load = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready' };

export default function AlertCentre({ selected, mine }: { selected: string | null; mine: boolean }) {
  const router = useRouter();
  const [filter, setFilter] = useState(mine ? MINE : START);
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [block, setBlock] = useState<TenantBlock | null>(null);
  const [groups, setGroups] = useState<AlertGroup[]>([]);
  const [assigned, setAssigned] = useState(0);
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
        const page = await listAlertGroups(toQuery(filter));
        if (gen !== generation.current) return;
        setGroups((old) => {
          const next = mergeFirstPage(old, page);
          // «Цааш»-аар ачаалсан мөр үлдсэн бол тэдний cursor хүчинтэй хэвээр.
          if (next.length === page.data.length) setCursor(page.next_cursor);
          return next;
        });
        setLoad({ state: 'ready' });
        // Тоо гарахгүй байх нь жагсаалтад саад болохгүй.
        countAlerts().then(
          (n) => {
            setAssigned(n.assigned);
          },
          () => undefined,
        );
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
    setGroups([]);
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
      const page = await listAlertGroups({ ...toQuery(filter), after: cursor });
      if (gen === generation.current) {
        setGroups((old) => appendPage(old, page));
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
  const acknowledge = async (list: AlertGroup[]) => {
    setBusy(true);
    setNotice(null);
    let [asked, taken] = [0, 0];
    const handled: string[] = [];
    try {
      for (const g of list) {
        const members = await groupMembers(g, { status: 'new', assignee: toQuery(filter).assignee });
        for (let i = 0; i < members.length; i += MAX_ACKNOWLEDGE) {
          const ids = members.slice(i, i + MAX_ACKNOWLEDGE).map((a) => a.id);
          taken += (await acknowledgeAlerts(ids)).length;
          asked += ids.length;
          handled.push(...ids);
        }
      }
      setNotice({
        text:
          taken === asked
            ? tr('{0} анхааруулга хүлээн авлаа', String(taken))
            : tr('{0} анхааруулга хүлээн авлаа. Бусдыг нь өөр хүн аль хэдийн хүлээн авсан', String(taken)),
      });
    } catch (err) {
      setNotice({ text: handle(err), bad: true });
    }
    // Дундаас нь алдаа гарсан ч хүлээн авсан нь жагсаалтаас арилна.
    if (handled.length > 0) acknowledged(handled);
    setBusy(false);
  };

  const patch = (p: Partial<Filter>) => {
    setNotice(null);
    setFilter((f) => ({ ...f, ...p }));
  };
  const open = (id: string | null) => {
    router.replace(id === null ? '/alerts' : `/alerts?id=${id}`, { scroll: false });
  };

  const places = useAddresses(groups.flatMap((g) => (g.latest.location ? [g.latest.location] : [])));
  if (block) return <TenantBlockedNotice block={block} />;

  const pending = groups.filter((g) => g.new_count > 0);
  const chosen = pending.filter((g) => checked.has(groupKey(g)));
  const total = chosen.reduce((n, g) => n + g.new_count, 0);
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
          <button
            type="button"
            className="nm-btn nm-btn--secondary nm-btn--sm al-mine"
            aria-pressed={filter.mine}
            onClick={() => {
              setNotice(null);
              setFilter(filter.mine ? START : MINE);
            }}
          >
            {tr('Надад оноосон')}
            {assigned > 0 && (
              <span className="nm-navcount" aria-label={tr('{0} хариу хүлээж байна', String(assigned))}>
                {assigned >= COUNT_CAP ? '99+' : assigned}
              </span>
            )}
          </button>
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
                  setChecked(new Set(e.target.checked ? pending.map(groupKey) : []));
                }}
              />
              {chosen.length > 0 ? tr('{0} анхааруулга сонгосон', String(total)) : tr('Бүгдийг сонгох')}
            </label>
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm"
              disabled={busy || chosen.length === 0}
              onClick={() => void acknowledge(chosen)}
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
          {load.state === 'ready' && groups.length === 0 && (
            <div className="nm-empty">
              <p className="nm-strong">{filter.mine ? tr('Танд оноосон анхааруулга алга') : EMPTY[filter.status]}</p>
              <p className="nm-muted">
                {filter.mine
                  ? tr('Хэн нэг нь танд хариуцуулбал энд гарч ирнэ.')
                  : filter.severity || filter.rule
                    ? tr('Шүүлтүүрээ өөрчилж үзнэ үү.')
                    : tr('Асаалттай дүрмийн нөхцөл биелэхэд энд гарч ирнэ.')}
              </p>
            </div>
          )}
          <ol className="al-list">
            {groups.map((g) => {
              const key = groupKey(g);
              return (
                <AlertRow
                  key={key}
                  group={g}
                  places={places}
                  selected={selected}
                  now={now}
                  canAct={canAct}
                  checked={checked.has(key)}
                  onCheck={(on) => {
                    const next = new Set(checked);
                    if (on) next.add(key);
                    else next.delete(key);
                    setChecked(next);
                  }}
                  onOpen={open}
                  loadMembers={(x) => groupMembers(x, { status: filter.status, assignee: toQuery(filter).assignee })}
                />
              );
            })}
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
