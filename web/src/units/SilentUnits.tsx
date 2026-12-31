'use client';
// Мэдээлэл ирэхээ больсон машинууд (M08): хэд хоног чимээгүй, сүүлд хаана, ямар байдалтай байсан.
import { t } from '@/i18n/t';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { type Address, addressKey, addressText } from '@/addresses/addresses-api';
import { useAddresses } from '@/addresses/use-addresses';
import { ruleText } from '@/alerts/rule-form';
import type { AlertRule } from '@/alerts/rules-api';
import { canEditGeofences } from '@/geofences/geofence-api';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { toLogin } from '@/shell/to-login';
import { UnitBadge } from '@/ui/UnitBadge';
import { dateTime, userZone } from '@/ui/zone';
import { ListState } from '@/users/ListState';
import { AuthRequiredError } from './load-states';
import {
  lastText,
  loadSilent,
  ofKind,
  longerThan,
  searchSilent,
  SILENT_DAYS,
  SILENT_KINDS,
  type SilentDays,
  type SilentKind,
  silenceRules,
  silentDays,
  type SilentList,
  type SilentUnit,
} from './silent-api';
import { canConfigureUnits } from './unit-form';
import { iconOf } from './unit-info';
import { mapLink } from './map-link';

const PAGE_SIZE = 100;
const KIND_LABEL: Record<SilentKind, string> = { all: t('Бүгд'), lost: t('Тасарсан'), never: t('Огт холбогдоогүй') };
const HINT: Record<SilentKind, string> = {
  all: t('Ашиглагдаж байгаа, төхөөрөмжтэй машинууд. Түр зогсоосон, төхөөрөмжгүй машин энд орохгүй.'),
  lost: t('Өмнө нь мэдээлэл илгээж байсан машинууд. Тэжээл, антенн, SIM-ийн дата эрхийг шалгана уу.'),
  never: t('Суурилуулснаас хойш нэг ч мессеж ирээгүй. IMEI, SIM, төхөөрөмжийн серверийн тохиргоог шалгана уу.'),
};

export default function SilentUnits() {
  const { block, handle } = useSettingsErrors();
  const [list, setList] = useState<(SilentList & { at: number }) | null>(null);
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const [busy, setBusy] = useState(true);
  const [version, setVersion] = useState(0);
  const [days, setDays] = useState<SilentDays>(3);
  const [kind, setKind] = useState<SilentKind>('all');
  const [q, setQ] = useState('');
  const [size, setSize] = useState(PAGE_SIZE);
  const [canEdit, setCanEdit] = useState(false);
  const [rules, setRules] = useState<{ list: AlertRule[]; canAdd: boolean } | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadSilent().then(
      (l) => {
        if (cancelled) return;
        setList({ ...l, at: Date.now() });
        setFailed(null);
        setBusy(false);
      },
      (err: unknown) => {
        if (cancelled) return;
        if (err instanceof AuthRequiredError) toLogin();
        const status = err instanceof Error && 'status' in err ? err.status : 0;
        setFailed({ text: handle(err), forbidden: status === 403 });
        setBusy(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [version, handle]);
  useEffect(() => {
    let cancelled = false;
    void canConfigureUnits().then((ok) => {
      if (!cancelled) setCanEdit(ok);
    });
    void Promise.all([silenceRules(), canEditGeofences()]).then(([found, canAdd]) => {
      if (!cancelled && found) setRules({ list: found, canAdd });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const reload = () => {
    setBusy(true);
    setVersion((v) => v + 1);
  };
  const found = useMemo(() => (list ? searchSilent(list.units, q) : []), [list, q]);
  const old = list ? longerThan(found, days, list.at) : [];
  const shown = ofKind(old, kind);
  const ready = !block && !failed && list !== null;
  const places = useAddresses(ready ? shown.slice(0, size).flatMap((u) => u.last ?? []) : []);

  return (
    <div className="units-page">
      <div className="nm-pagehead">
        <h1>
          <span className="nm-crumbs" aria-label={t('Зам#хуудас')}>
            <Link href="/units">{t('Машинууд')}</Link>
            <span aria-hidden="true">/</span>
          </span>{' '}
          {t('Мэдээлэл ирээгүй')}
        </h1>
        <button type="button" className="nm-btn nm-btn--secondary" disabled={busy} onClick={reload}>
          {busy ? t('Шалгаж байна…') : t('Дахин шалгах')}
        </button>
      </div>
      <div className="nm-toolbar">
        <input
          className="nm-input ar-units__search"
          type="search"
          placeholder={t('Нэр, улсын дугаар, марк')}
          aria-label={t('Машин хайх')}
          maxLength={100}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setSize(PAGE_SIZE);
          }}
        />
        <div className="nm-segmented" role="group" aria-label={t('Хэд хоногоос удаан')}>
          {SILENT_DAYS.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={days === d}
              onClick={() => {
                setDays(d);
                setSize(PAGE_SIZE);
              }}
            >
              {t('{0}+ хоног', d)}
              {list && <span className="nm-count">{ofKind(longerThan(found, d, list.at), kind).length}</span>}
            </button>
          ))}
        </div>
        <div className="nm-segmented" role="group" aria-label={t('Төрлөөр шүүх')}>
          {SILENT_KINDS.map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={kind === k}
              onClick={() => {
                setKind(k);
                setSize(PAGE_SIZE);
              }}
            >
              {KIND_LABEL[k]}
              {list && <span className="nm-count">{ofKind(old, k).length}</span>}
            </button>
          ))}
        </div>
      </div>
      <div className="units-page__table">
        {ready && rules && (rules.list.length > 0 || rules.canAdd) && <Notify list={rules.list} />}
        {ready && list.degraded && (
          <div className="nm-notice nm-notice--warning units-page__msg" role="status">
            <div>
              <div className="nm-notice__title">{t('Мэдээлэл бүрэн биш байж магадгүй')}</div>
              {t('30 хоногоос удаан чимээгүй машин одоогоор «Огт холбогдоогүй» гэж харагдана. Дараа дахин шалгана уу.')}
            </div>
          </div>
        )}
        <div className="units-page__msg">
          <ListState
            block={block}
            loading={list === null}
            failed={failed}
            forbidden={t('Энэ жагсаалтыг байршил харах эрхтэй хүн харна')}
            retry={reload}
          />
          {ready && (
            <p className="nm-muted">
              {shown.length > 0
                ? HINT[kind]
                : q.trim()
                  ? t('Хайлтад тохирох машин алга.')
                  : kind !== 'all' && old.length > 0
                    ? t('Энэ төрөлд машин алга.')
                    : t('{0} хоногоос удаан чимээгүй машин алга.', String(days))}
            </p>
          )}
        </div>
        {ready && shown.length > 0 && (
          <table className="nm-table nm-table--cards" aria-label={t('Мэдээлэл ирээгүй машинууд')}>
            <thead>
              <tr>
                <th scope="col">{t('Машин')}</th>
                <th scope="col" className="is-num">
                  {t('Чимээгүй')}
                </th>
                <th scope="col">{t('Сүүлийн мессеж')}</th>
                <th scope="col">{t('Тасрах үед')}</th>
                <th scope="col">
                  <span className="nm-sr">{t('Үйлдэл')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.slice(0, size).map((u) => (
                <Row
                  key={u.row.rec.id}
                  u={u}
                  now={list.at}
                  canEdit={canEdit}
                  address={u.last ? places.get(addressKey(u.last)) : undefined}
                />
              ))}
            </tbody>
          </table>
        )}
        {ready && shown.length > size && (
          <div className="au-more units-page__msg">
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm"
              onClick={() => {
                setSize(size + PAGE_SIZE);
              }}
            >
              {t('Цааш харах ({0})', shown.length - size)}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Хуудсыг нээхгүйгээр мэдэх: «Холболт тасрах» дүрэм (M02). */
function Notify({ list }: { list: AlertRule[] }) {
  const [first] = list;
  return (
    <div className="nm-notice nm-notice--info units-page__msg">
      <div>
        <div className="nm-notice__title">
          {first ? t('Холболт тасрахад автоматаар мэдэгдэнэ') : t('Холболт тасрахад автоматаар мэдэгдэх үү?')}
        </div>
        {first ? (
          <>
            «{first.name}»{list.length > 1 ? t(' ба өөр {0} дүрэм', String(list.length - 1)) : ''}. {ruleText(first)}.{' '}
            <Link href="/settings/alert-rules" className="units-page__track">
              {t('Дүрэм харах')}
            </Link>
          </>
        ) : (
          <>
            {t('Дүрэм нэмснээс хойш мэдээлэл илгээгээд тасарсан машинд ажиллана.')}{' '}
            <Link href="/settings/alert-rules?template=offline" className="units-page__track">
              {t('Дүрэм нэмэх')}
            </Link>
          </>
        )}
        {' · '}
        <Link href="/settings/notifications" className="units-page__track">
          {t('И-мэйл, Telegram тохируулах')}
        </Link>
      </div>
    </div>
  );
}

function Row({
  u,
  now,
  canEdit,
  address,
}: {
  u: SilentUnit;
  now: number;
  canEdit: boolean;
  address?: Address | undefined;
}) {
  const { rec } = u.row;
  const place = addressText(address);
  return (
    <tr>
      <td className="c-main">
        <span className="nm-cellmain">
          <UnitBadge icon={iconOf(rec)} color={rec.color} status={u.row.status} size="sm" />
          <span>
            {rec.name}
            {rec.plate_number && rec.plate_number !== rec.name ? (
              <small className="nm-num">{rec.plate_number}</small>
            ) : null}
          </span>
        </span>
      </td>
      <td className="is-num c-side">
        <strong>{t('{0} хоног', silentDays(u, now))}</strong>
      </td>
      <td className="c-line">
        {u.never ? (
          <span className="nm-cellmain">
            <span>
              {t('Огт холбогдоогүй')}
              <small className="nm-num">{t('Суурилуулсан {0}', localTime(u.sinceMs))}</small>
            </span>
          </span>
        ) : (
          <span className="nm-num">{localTime(u.sinceMs)}</span>
        )}
      </td>
      <td className="c-line">
        {lastText(u)}
        {place && <small className="point-address__at">{place}</small>}
      </td>
      <td className="c-line">
        <span className="ar-units__acts">
          {u.last && (
            <Link href={mapLink(rec.id)} className="units-page__track">
              {t('Газрын зураг')}
            </Link>
          )}
          <Link href={`/units/${rec.id}/messages`} className="units-page__track">
            {t('Мессеж')}
          </Link>
          {canEdit && (
            <Link href={`/units/${rec.id}/connections`} className="units-page__track">
              {t('Холболт')}
            </Link>
          )}
          {canEdit && (
            <Link
              href={`/units/${rec.id}/edit`}
              className="nm-btn nm-btn--secondary nm-btn--sm"
              aria-label={t('{0}: төхөөрөмж', rec.name)}
            >
              {t('Төхөөрөмж')}
            </Link>
          )}
        </span>
      </td>
    </tr>
  );
}

const localTime = (ms: number): string => dateTime(ms, userZone()).slice(0, 16);
