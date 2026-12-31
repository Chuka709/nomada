'use client';
// Жолооч нар (M04): хайх, шүүх; баруун талд дэлгэрэнгүй эсвэл маягт.
import { t as tr } from '@/i18n/t';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { LeaveDialog } from '@/geofences/fields';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { phoneNumbers } from '@/places/places-api';
import { useModules } from '@/shell/modules-store';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { Avatar } from './Avatar';
import DriverDetail from './DriverDetail';
import DriverForm from './DriverForm';
import { type Driver, type DriverAccess, listDrivers, loadDriverAccess, type Tab } from './drivers-api';
import { LicenceExpiry } from './Licence';

const TABS: { key: Tab; label: string; empty: string }[] = [
  { key: 'active', label: tr('Идэвхтэй'), empty: tr('Тохирох жолооч алга.') },
  { key: 'free', label: tr('Машингүй'), empty: tr('Бүх жолооч машинтай байна.') },
  {
    key: 'licence',
    label: tr('Үнэмлэх дуусах'),
    empty: tr('30 хоногийн дотор үнэмлэхийн хугацаа дуусах жолооч алга.'),
  },
  { key: 'archived', label: tr('Ажлаас гарсан'), empty: tr('Ажлаас гарсан жолооч алга.') },
];
type Panel = { kind: 'detail'; id: string } | { kind: 'form'; driver: Driver | null } | null;

export default function DriversView({ initialDriver }: { initialDriver: string | null }) {
  const { block, handle } = useSettingsErrors();
  const modules = useModules();
  const [access, setAccess] = useState<DriverAccess | null>(null);
  const [tab, setTab] = useState<Tab>('active');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [list, setList] = useState<{ data: Driver[]; next: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [panel, setPanel] = useState<Panel>(initialDriver ? { kind: 'detail', id: initialDriver } : null);
  // Маягтад хадгалаагүй зүйл байхад өөр самбар нээх гэвэл эхлээд асууна.
  const dirty = useRef(false);
  const [pending, setPending] = useState<Panel>(null);
  const onDirty = useCallback((d: boolean) => {
    dirty.current = d;
  }, []);
  const go = (p: Panel) => {
    if (dirty.current) setPending(p);
    else setPanel(p);
  };

  useEffect(() => {
    let cancelled = false;
    loadDriverAccess().then(
      (a) => {
        if (!cancelled) setAccess(a);
      },
      (err: unknown) => {
        if (!cancelled) setError(handle(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [handle]);
  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(q);
    }, 300);
    return () => {
      clearTimeout(t);
    };
  }, [q]);
  const canView = access?.view ?? false;
  useEffect(() => {
    if (!canView) return;
    let cancelled = false;
    listDrivers(tab, query, null).then(
      (p) => {
        if (cancelled) return;
        setList({ data: p.data, next: p.next_cursor });
        setError(null);
      },
      (err: unknown) => {
        if (!cancelled) setError(handle(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [canView, tab, query, version, handle]);

  const refresh = useCallback(() => {
    setVersion((v) => v + 1);
  }, []);
  const close = useCallback(() => {
    setPanel(null);
  }, []);
  if (block) return <TenantBlockedNotice block={block} />;
  if (access && !access.view) {
    return (
      <div className="units-page">
        <div className="nm-pagehead">
          <h1>{tr('Жолооч')}</h1>
        </div>
        <p className="nm-muted units-page__msg">
          {tr('Жолоочийн мэдээлэл харах эрх алга. Байгууллагын эзэнд хандана уу.')}
        </p>
      </div>
    );
  }

  const selected = panel?.kind === 'detail' ? panel.id : null;
  const pristine = tab === 'active' && query.trim() === '';
  const add = access?.manage && (
    <button
      type="button"
      className="nm-btn nm-btn--primary"
      onClick={() => {
        go({ kind: 'form', driver: null });
      }}
    >
      {tr('Жолооч нэмэх')}
    </button>
  );
  return (
    <div className={panel ? 'ord has-panel' : 'ord'}>
      <div className="units-page">
        <div className="nm-pagehead">
          <h1>{tr('Жолооч')}</h1>
          <div className="units-page__actions">
            {access?.reports && modules?.includes('reports') && (
              <Link href="/reports?goal=driver_score" className="nm-btn nm-btn--secondary">
                {tr('Жолоодлогын үнэлгээ')}
              </Link>
            )}
            {add}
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
              placeholder={tr('Нэр, утас, үнэмлэхийн дугаар')}
              aria-label={tr('Жолооч хайх')}
              maxLength={200}
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
              }}
            />
          </div>
          <div className="nm-segmented" role="group" aria-label={tr('Шүүх')}>
            {TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                aria-pressed={tab === t.key}
                onClick={() => {
                  setTab(t.key);
                }}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
        <div className="units-page__table">
          {error ? (
            <div className="nm-notice nm-notice--danger units-page__msg" role="alert">
              <div>
                <div className="nm-notice__title">{tr('Жолоочийг ачаалж чадсангүй')}</div>
                {error}
              </div>
            </div>
          ) : !list ? (
            <p className="nm-muted units-page__msg" role="status">
              {tr('Ачаалж байна…')}
            </p>
          ) : list.data.length === 0 ? (
            pristine ? (
              <div className="units-page__msg">
                <p className="nm-strong">{tr('Жолооч бүртгээгүй байна')}</p>
                <p className="nm-muted">
                  {tr('Жолоочоо бүртгээд машинд оноовол хэн, хэзээ, аль машин жолоодсон нь түүхэнд үлдэнэ.')}
                </p>
              </div>
            ) : (
              <p className="nm-muted units-page__msg">
                {query.trim() === '' ? TABS.find((t) => t.key === tab)?.empty : tr('Тохирох жолооч алга.')}
              </p>
            )
          ) : (
            <table className="nm-table nm-table--cards ord-table drv-table" aria-label={tr('Жолооч')}>
              <thead>
                <tr>
                  <th scope="col">{tr('Нэр')}</th>
                  <th scope="col">{tr('Машин')}</th>
                  <th scope="col">{tr('Утас')}</th>
                  <th scope="col">{tr('Үнэмлэх')}</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((d) => (
                  <tr
                    key={d.id}
                    aria-selected={selected === d.id}
                    onClick={() => {
                      go({ kind: 'detail', id: d.id });
                    }}
                  >
                    <td className="c-main">
                      <div className="drv-who">
                        <Avatar driver={d} />
                        <div>
                          <button type="button" className="ord-link ord-clip">
                            {d.name}
                          </button>
                          {d.group && <small className="ord-clip nm-muted">{d.group.name}</small>}
                        </div>
                      </div>
                    </td>
                    <td className="c-line">
                      {d.assignment ? (
                        d.assignment.unit ? (
                          <div className="ord-clip">{d.assignment.unit.name}</div>
                        ) : (
                          <span className="nm-muted">{tr('Өөр бүлгийн машин')}</span>
                        )
                      ) : (
                        <span className="nm-muted">—</span>
                      )}
                    </td>
                    <td className="nm-num drv-phones c-side">
                      {d.phone ? (
                        phoneNumbers(d.phone).map((p) => <div key={p.href}>{p.label}</div>)
                      ) : (
                        <span className="nm-muted">—</span>
                      )}
                    </td>
                    <td className="c-line">
                      {d.licence_classes.length > 0 && <span>{d.licence_classes.join(', ')} </span>}
                      {d.licence_expires_on ? (
                        <small>
                          <LicenceExpiry day={d.licence_expires_on} />
                        </small>
                      ) : (
                        d.licence_classes.length === 0 && <span className="nm-muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {list?.next && !error && (
            <div className="units-page__msg">
              <button
                type="button"
                className="nm-btn nm-btn--secondary"
                disabled={more}
                onClick={() => {
                  setMore(true);
                  setMoreError(null);
                  const from = list;
                  listDrivers(tab, query, list.next)
                    .then(
                      (p) => {
                        // Энэ хооронд шүүлтүүр солигдсон бол хуучин хуудсыг залгахгүй.
                        setList((cur) =>
                          cur === from ? { data: [...cur.data, ...p.data], next: p.next_cursor } : cur,
                        );
                      },
                      (err: unknown) => {
                        setMoreError(handle(err));
                      },
                    )
                    .finally(() => {
                      setMore(false);
                    });
                }}
              >
                {more ? tr('Ачаалж байна…') : tr('Дараагийн 100')}
              </button>
              {moreError && (
                <p className="nm-field__error" role="alert">
                  {moreError}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
      {panel && access && (
        <aside className="ord__panel" aria-label={tr('Жолоочийн самбар')}>
          {panel.kind === 'detail' ? (
            <DriverDetail
              key={panel.id}
              id={panel.id}
              version={version}
              canManage={access.manage}
              canSeeLogins={access.logins}
              onError={handle}
              onClose={close}
              onChanged={refresh}
              onDeleted={() => {
                close();
                refresh();
              }}
              onEdit={(driver) => {
                setPanel({ kind: 'form', driver });
              }}
            />
          ) : (
            <DriverForm
              key={panel.driver?.id ?? 'new'}
              driver={panel.driver}
              groupRequired={access.groupRequired}
              onError={handle}
              onDirty={onDirty}
              onCancel={() => {
                setPanel(panel.driver ? { kind: 'detail', id: panel.driver.id } : null);
              }}
              onSaved={(d) => {
                setPanel({ kind: 'detail', id: d.id });
                refresh();
              }}
            />
          )}
        </aside>
      )}
      {pending && (
        <LeaveDialog
          onStay={() => {
            setPending(null);
          }}
          onLeave={() => {
            setPending(null);
            setPanel(pending);
          }}
        />
      )}
    </div>
  );
}
