'use client';
// «Өнөөдөр»: ээлж эхлэхэд нээх хуудас. Машины төлөв, шинэ анхааруулга, хоцорсон захиалга, хугацаа нь дуусах баримтаас
// одоо анхаарах зүйлийг нэг дор. Хэсэг бүр тусдаа ачаална; эрхгүй хэсэг харагдахгүй.
import { t } from '@/i18n/t';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { countAlerts, listAlerts } from '@/alerts/alerts-api';
import { listDrivers } from '@/drivers/drivers-api';
import { StartCard } from '@/help/StartCard';
import { MAX_GAP_UNITS } from '@/network/gaps-api';
import { useGaps } from '@/network/use-gaps';
import { listDriverActions, listOrders, OPEN, ordersSummary } from '@/orders/orders-api';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { clock } from '@/ui/when';
import { StatusGlyph } from '@/ui/UnitBadge';
import { UNIT_STATUS_LABEL } from '@/ui/unit-visuals';
import { dateTime, userZone } from '@/ui/zone';
import { listDocuments } from '@/units/documents-api';
import { listMaintenance } from '@/units/maintenance-api';
import { loadAllStates } from '@/units/load-states';
import { loadSilent } from '@/units/silent-api';
import { loadUnitRows } from '@/units/unit-info';
import { buildRows, countByStatus, UnitRecord } from '@/units/units-list';
import {
  alertItems,
  assignedItem,
  DAY_MS,
  documentItems,
  type Item,
  LEVEL_LABEL,
  licenceItems,
  lostItems,
  maintenanceItems,
  orderItems,
  orderNotes,
  readAll,
  sections,
  silentItems,
} from './today';
import { isForbidden, type Source, useSource } from './use-source';

const LIVE_MS = 60_000;
/** Ховор өөрчлөгддөг: чимээгүй машин, үнэмлэх, баримт. */
const SLOW_MS = 10 * 60_000;

const loadUnits = async () => {
  const [records, { states }] = await Promise.all([loadUnitRows('name', UnitRecord), loadAllStates()]);
  return { rows: buildRows(records, states), states };
};
const loadAlerts = async () => {
  const from = new Date(Date.now() - DAY_MS).toISOString();
  // Түвшин бүрийг тусад нь: олон «мэдээлэл» анхааруулга ноцтойг нь хуудаснаас шахахгүй.
  const [count, ...pages] = await Promise.all([
    countAlerts(),
    ...(['critical', 'warning', 'info'] as const).map((severity) =>
      listAlerts({ status: 'new', severity, from, limit: 200 }),
    ),
  ]);
  return { ...count, list: pages.flatMap((p) => p.data) };
};
const loadOrders = async () => {
  const [summary, actions, list] = await Promise.all([
    ordersSummary(),
    // Дэмжлэгийн харах горимд хаалттай: захиалга нь харагдсаар.
    listDriverActions().catch((err: unknown) => {
      if (isForbidden(err)) return [];
      throw err;
    }),
    // API шинэ захиалгаас эхэлдэг; хоцорсон нь хуучин тал дээр байх тул дуустал уншина.
    readAll((after) => listOrders({ status: OPEN, q: '', missing: false }, after)),
  ]);
  const open = OPEN.reduce((n, s) => n + (summary.counts[s] ?? 0), 0);
  return { list, open, unassigned: summary.counts.new ?? 0, actions: actions.length };
};
const loadLicences = () => readAll((after) => listDrivers('licence', '', after));
const loadDocuments = async () => {
  const pages = await Promise.all(
    (['expired', 'expiring'] as const).map((state) => readAll((after) => listDocuments({ state }, after, 100))),
  );
  return pages.flat();
};
const loadMaintenance = async () => {
  const pages = await Promise.all(
    (['overdue', 'soon'] as const).map((state) => readAll((after) => listMaintenance({ state }, after, 100))),
  );
  return pages.flat();
};
const silent = async () => (await loadSilent()).units;

const dataOf = <T,>(s: Source<T>): T | null => (s.state === 'ready' ? s.data : null);
const NAME = {
  units: t('Машины төлөв'),
  alerts: t('Анхааруулга'),
  orders: t('Захиалга'),
  silent: t('Мэдээлэл ирээгүй машин'),
  licences: t('Жолоочийн үнэмлэх'),
  documents: t('Машины баримт#олон'),
  maintenance: t('Засвар үйлчилгээ'),
};
const STATUSES = ['moving', 'idle', 'stopped', 'no_gps', 'offline'] as const;

export default function Today({ user }: { user: string }) {
  const all = {
    units: useSource(loadUnits, LIVE_MS),
    alerts: useSource(loadAlerts, LIVE_MS),
    orders: useSource(loadOrders, LIVE_MS),
    silent: useSource(silent, SLOW_MS),
    licences: useSource(loadLicences, SLOW_MS),
    documents: useSource(loadDocuments, SLOW_MS),
    maintenance: useSource(loadMaintenance, SLOW_MS),
  };
  const [units, alerts, orders] = [dataOf(all.units.source), dataOf(all.alerts.source), dataOf(all.orders.source)];
  const [quiet, licences, documents, maintenance] = [
    dataOf(all.silent.source),
    dataOf(all.licences.source),
    dataOf(all.documents.source),
    dataOf(all.maintenance.source),
  ];
  const list = Object.values(all);
  const sources = list.map((x) => x.source);
  const now = Math.max(0, ...sources.map((s) => (s.state === 'ready' ? s.at : 0)));

  // Удаан тасарснаас нь эхэлж тайлбарлана.
  const lost = units ? lostItems(units.rows, units.states, now).sort((a, b) => a.rank - b.rank) : [];
  const gaps = useGaps(lost.slice(0, MAX_GAP_UNITS).flatMap((i) => i.unitId ?? []));
  const items: Item[] = [
    ...(units ? lostItems(units.rows, units.states, now, gaps) : []),
    ...(orders ? [...orderItems(orders.list, now), ...orderNotes(orders.unassigned, orders.actions)] : []),
    ...(alerts ? [...alertItems(alerts.list, now), ...assignedItem(alerts.assigned)] : []),
    ...(licences ? licenceItems(licences, now) : []),
    ...(maintenance ? maintenanceItems(maintenance) : []),
    ...(documents ? documentItems(documents) : []),
    ...(quiet ? silentItems(quiet) : []),
  ];
  const groups = sections(items);

  const blocked = sources.find((s) => s.state === 'blocked');
  if (blocked) return <TenantBlockedNotice block={blocked.block} />;

  const nothing = sources.every((s) => s.state === 'hidden');
  const loading = sources.some((s) => s.state === 'loading');
  const failed = (Object.keys(all) as (keyof typeof all)[]).filter((k) => {
    const s = all[k].source;
    return s.state === 'failed' || (s.state === 'ready' && s.failed);
  });
  const reload = () => {
    list.forEach((x) => {
      x.reload();
    });
  };
  const counts = units && countByStatus(units.rows);
  return (
    <div className="today">
      <div className="today__in">
        <header className="today__head">
          <div>
            <h1>{t('Өнөөдөр')}</h1>
            <p className="nm-muted nm-num" aria-live="polite">
              {now > 0 && (
                <>
                  {dateTime(now, userZone()).slice(0, 10)} · {t('{0}-д шинэчилсэн', clock(new Date(now)))}
                </>
              )}
            </p>
          </div>
          <button type="button" className="nm-btn nm-btn--secondary" onClick={reload}>
            {t('Шинэчлэх')}
          </button>
        </header>

        <StartCard user={user} />

        <ul className="today__tiles" aria-label={t('Одоогийн байдал')}>
          {all.units.source.state !== 'hidden' &&
            STATUSES.map((s) => (
              <Tile key={s} href={`/units?status=${s}`} label={UNIT_STATUS_LABEL[s]} value={counts?.[s]}>
                <StatusGlyph status={s} />
              </Tile>
            ))}
          {all.alerts.source.state !== 'hidden' && (
            <Tile
              href="/alerts"
              label={t('Чухал анхааруулга')}
              value={alerts && alerts.count >= 100 ? '99+' : alerts?.count}
            />
          )}
          {all.orders.source.state !== 'hidden' && (
            <Tile href="/orders" label={t('Нээлттэй захиалга')} value={orders?.open} />
          )}
        </ul>

        {failed.length > 0 && (
          <p className="today__failed" role="alert">
            {t('Шинэчилж чадсангүй: {0}. Доорх жагсаалт дутуу байж болно.', failed.map((k) => NAME[k]).join(', '))}
          </p>
        )}

        {groups.map((g) => (
          <section key={g.level} className="today__group" data-level={g.level} aria-labelledby={`today-${g.level}`}>
            <h2 id={`today-${g.level}`}>{LEVEL_LABEL[g.level]}</h2>
            <ul>
              {g.items.map((i) => (
                <li key={i.key} className="today__item">
                  <Link href={i.href} className="today__link">
                    <span className="nm-strong">{i.title}</span>
                    <span className="nm-muted">{i.text}</span>
                  </Link>
                  {i.phone && (
                    <a href={i.phone.href} className="nm-btn nm-btn--secondary nm-btn--sm">
                      {t('Залгах')}
                    </a>
                  )}
                  <Link
                    href={i.href}
                    className="nm-btn nm-btn--secondary nm-btn--sm today__go"
                    aria-label={t('{0}: {1}', i.title, i.action)}
                  >
                    {i.action}
                  </Link>
                </li>
              ))}
              {g.more.map((m) => (
                <li key={m.kind} className="today__more">
                  <Link href={m.href}>{m.text}</Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {loading && <p className="nm-muted">{t('Ачаалж байна…')}</p>}
        {nothing && (
          <div className="nm-empty">
            <p className="nm-strong">{t('Энэ хуудсанд танд харагдах мэдээлэл алга')}</p>
            <p className="nm-muted">{t('Таны эрхээр нээгдэх хуудсыг дээд цэснээс сонгоно уу.')}</p>
          </div>
        )}
        {!nothing && !loading && failed.length === 0 && groups.length === 0 && (
          <div className="nm-empty">
            <p className="nm-strong">{t('Одоогоор анхаарах зүйл алга')}</p>
            <p className="nm-muted">{t('Шинэ зүйл гарвал энд өөрөө нэмэгдэнэ.')}</p>
          </div>
        )}
      </div>
    </div>
  );
}

function Tile({
  href,
  label,
  value,
  children,
}: {
  href: string;
  label: string;
  value: number | string | undefined;
  children?: ReactNode;
}) {
  return (
    <li>
      <Link href={href} className="today__tile">
        <b className="nm-num">
          {children}
          {value ?? '–'}
        </b>
        <span>{label}</span>
      </Link>
    </li>
  );
}
