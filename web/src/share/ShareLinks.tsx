'use client';

// Тохиргоо → Хуваалцсан холбоос: байгууллагаас гадагш өгсөн бүх холбоос нэг дор, цуцлах.
import { t } from '@/i18n/t';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { GeofencesError } from '@/geofences/geofence-api';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { whenText } from '@/ui/when';
import { RevokeButton } from './RevokeButton';
import { listLinks, type ShareLink, STATE_LABEL } from './share-api';

type Tab = 'active' | 'ended';
interface Rows {
  list: ShareLink[];
  next: string | null;
  at: Date;
}

export default function ShareLinks() {
  const { block, handle } = useSettingsErrors();
  const [tab, setTab] = useState<Tab>('active');
  const [rows, setRows] = useState<Partial<Record<Tab, Rows>>>({});
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const [notice, setNotice] = useState('');
  const load = useCallback(
    (what: Tab, after: string | null) =>
      listLinks({ state: what, ...(after ? { after } : {}) }).then(
        (p) => {
          setFailed(null);
          setRows((old) => ({
            ...old,
            [what]: {
              list: after ? [...(old[what]?.list ?? []), ...p.data] : p.data,
              next: p.next_cursor,
              at: new Date(),
            },
          }));
        },
        (err: unknown) => {
          setFailed({ text: handle(err), forbidden: err instanceof GeofencesError && err.status === 403 });
        },
      ),
    [handle],
  );
  useEffect(() => {
    void load(tab, null);
  }, [load, tab]);
  // Таб бүр тусдаа: хоцорсон хариу нөгөө табын мөрийг дарахгүй.
  const shown = rows[tab] ?? null;

  return (
    <section className="settings-main" aria-labelledby="shr-title">
      <header className="settings-main__head">
        <div>
          <h1 id="shr-title">{t('Хуваалцсан холбоос')}</h1>
          <p className="nm-muted">
            {t(
              'Харилцагчдаа өгсөн байршлын холбоосууд. Шинээр үүсгэхдээ машины эсвэл захиалгын хуудаснаас «Хуваалцах» дарна.',
            )}
          </p>
        </div>
      </header>
      {!block && !failed?.forbidden && (
        <div className="nm-segmented shr-tabs">
          {(
            [
              ['active', t('Идэвхтэй#холбоос')],
              ['ended', t('Дууссан, 30 хоног')],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              aria-pressed={k === tab}
              onClick={() => {
                setNotice('');
                setTab(k);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <p className="settings-main__notice" role="status" aria-live="polite">
        {notice}
      </p>
      {block && <TenantBlockedNotice block={block} />}
      {!block && failed && (
        <div className="nm-empty" role="alert">
          <p>{failed.forbidden ? t('Холбоосыг захиалга удирдах эрхтэй хүн харна') : failed.text}</p>
          {!failed.forbidden && (
            <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" onClick={() => void load(tab, null)}>
              {t('Дахин оролдох')}
            </button>
          )}
        </div>
      )}
      {!block && !failed && !shown && <p className="nm-muted">{t('Ачаалж байна…')}</p>}
      {!block && !failed && shown?.list.length === 0 && (
        <div className="nm-empty">
          <p className="nm-strong">{tab === 'active' ? t('Идэвхтэй холбоос алга') : t('Дууссан холбоос алга')}</p>
        </div>
      )}
      {!block && shown && shown.list.length > 0 && (
        <div className="ar-scroll">
          <table className="nm-table nm-table--cards uf-table ar-table">
            <thead>
              <tr>
                <th>{t('Нэр')}</th>
                <th>{t('Юуных')}</th>
                <th>{t('Төлөв')}</th>
                <th>{t('Сүүлд нээсэн')}</th>
                <th>{t('Үүсгэсэн')}</th>
                <th>
                  <span className="nm-sr">{t('Үйлдэл')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.list.map((l) => (
                <tr key={l.id}>
                  <td className="nm-strong">{l.title}</td>
                  <td data-label={t('Юуных')}>
                    {l.unit && <Link href={`/units/${encodeURIComponent(l.unit.id)}`}>{l.unit.name}</Link>}
                    {l.order && (
                      <Link href={`/orders?order=${encodeURIComponent(l.order.id)}`}>
                        {t('Захиалга № {0}', String(l.order.number))}
                      </Link>
                    )}
                  </td>
                  <td data-label={t('Төлөв')}>
                    <span>{STATE_LABEL[l.state]}</span>
                    {l.state === 'active' && (
                      <span className="nm-muted ar-table__text">
                        {t('{0} хүртэл', whenText(l.expires_at, shown.at))}
                      </span>
                    )}
                    {l.state === 'paused' && (
                      <span className="nm-muted ar-table__text">
                        {t('Үүсгэсэн хүний эрх, харах машин өөрчлөгдсөн')}
                      </span>
                    )}
                  </td>
                  <td data-label={t('Сүүлд нээсэн')}>{l.opened_at ? whenText(l.opened_at, shown.at) : '—'}</td>
                  <td data-label={t('Үүсгэсэн')}>{l.created_by}</td>
                  <td className="is-num uf-table__actions">
                    {tab === 'active' && (
                      <RevokeButton
                        link={l}
                        onDone={() => {
                          setNotice(t('«{0}» холбоосыг цуцаллаа', l.title));
                          void load(tab, null);
                        }}
                        onError={(err) => {
                          setNotice(handle(err));
                        }}
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!block && shown?.next && (
        <button
          type="button"
          className="nm-btn nm-btn--secondary nm-btn--sm"
          onClick={() => void load(tab, shown.next)}
        >
          {t('Цааш')}
        </button>
      )}
    </section>
  );
}
