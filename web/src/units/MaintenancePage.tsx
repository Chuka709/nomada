'use client';
// Бүх машины засвар үйлчилгээ (M06): хэтэрсэн, дөхсөн нь эхэндээ. `unit` өгвөл нэг машиных, түүхтэй нь.
import { t } from '@/i18n/t';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { GeofencesError } from '@/geofences/geofence-api';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { Confirm } from '@/ui/dialogs';
import { dateTime, tenantZone } from '@/ui/zone';
import { ListState } from '@/users/ListState';
import { getUnit } from './copy-api';
import {
  deletePlan,
  getSummary,
  listMaintenance,
  type MaintenancePlan,
  type State,
  type Summary,
} from './maintenance-api';
import MaintenanceDialog, { type Editing } from './MaintenanceDialog';
import MaintenanceHistory from './MaintenanceHistory';
import MaintenanceTable from './MaintenanceTable';

const FILTERS = [
  ['', t('Бүгд')],
  ['overdue', t('Хугацаа өнгөрсөн#засвар')],
  ['soon', t('Дөхсөн#засвар')],
] as const satisfies readonly (readonly [State | '', string])[];
/** Шинэ төлөвлөгөөний өмнөх өдрүүдийг тооцож дуустал. */
const PENDING_MS = 10_000;

export default function MaintenancePage({ unitId }: { unitId: string | null }) {
  const { block, handle } = useSettingsErrors();
  const [state, setState] = useState<(typeof FILTERS)[number][0]>('');
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [version, setVersion] = useState(0);
  const [counts, setCounts] = useState<Summary | null>(null);
  const [list, setList] = useState<{ data: MaintenancePlan[]; next: string | null } | null>(null);
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const [paging, setPaging] = useState({ busy: false, error: '' });
  const [editing, setEditing] = useState<Editing | null>(null);
  /** Байгууллагын цагаар, цонх нээсэн үеийн. */
  const [today, setToday] = useState('');
  const [asking, setAsking] = useState<MaintenancePlan | null>(null);
  const [notice, setNotice] = useState('');
  const [name, setName] = useState('');
  const unit = unitId === null ? null : { id: unitId, name };

  useEffect(() => {
    const timer = setTimeout(() => {
      setQ(typed);
    }, 300);
    return () => {
      clearTimeout(timer);
    };
  }, [typed]);
  useEffect(() => {
    let cancelled = false;
    listMaintenance({ ...(unitId ? { unit: unitId } : {}), state, q }).then(
      (p) => {
        if (cancelled) return;
        setList({ data: p.data, next: p.next_cursor });
        setFailed(null);
        setPaging({ busy: false, error: '' });
      },
      (err: unknown) => {
        if (!cancelled)
          setFailed({ text: handle(err), forbidden: err instanceof GeofencesError && err.status === 403 });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [unitId, state, q, version, handle]);
  useEffect(() => {
    if (unitId) return;
    let cancelled = false;
    // Тоо нь туслах мэдээлэл: алдааг нь жагсаалт өөрөө хэлнэ.
    getSummary().then(
      (s) => {
        if (!cancelled) setCounts(s);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [unitId, version]);
  useEffect(() => {
    if (!unitId) return;
    let cancelled = false;
    getUnit(unitId).then(
      (u) => {
        if (!cancelled) setName(u.name);
      },
      (err: unknown) => {
        if (!cancelled)
          setFailed({
            text:
              err instanceof GeofencesError && err.status === 404
                ? t('Машин олдсонгүй эсвэл харах эрх танд алга')
                : handle(err),
            forbidden: false,
          });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [unitId, version, handle]);
  const waiting = list?.data.some((p) => p.pending) ?? false;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => {
      setVersion((n) => n + 1);
    }, PENDING_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [waiting, list]);

  const reload = () => {
    setVersion((n) => n + 1);
  };
  const more = async (from: NonNullable<typeof list>) => {
    setPaging({ busy: true, error: '' });
    try {
      const p = await listMaintenance({ ...(unitId ? { unit: unitId } : {}), state, q }, from.next);
      setList((now) => (now === from ? { data: [...from.data, ...p.data], next: p.next_cursor } : now));
      setPaging({ busy: false, error: '' });
    } catch (err) {
      setPaging({ busy: false, error: handle(err) });
    }
  };
  const open = (e: Editing) => {
    setToday(dateTime(Date.now(), tenantZone()).slice(0, 10));
    setEditing(e);
  };
  const ready = !block && !failed && list !== null;
  const filtered = state !== '' || q.trim() !== '';
  return (
    <div className="units-page">
      <div className="nm-pagehead">
        <h1>
          <span className="nm-crumbs" aria-label={t('Зам#хуудас')}>
            {unit ? (
              <Link href="/units/maintenance">{t('Засвар үйлчилгээ')}</Link>
            ) : (
              <Link href="/units">{t('Машинууд')}</Link>
            )}
            <span aria-hidden="true">/</span>
          </span>{' '}
          {unit ? unit.name : t('Засвар үйлчилгээ')}
        </h1>
        {ready && (
          <button
            type="button"
            className="nm-btn nm-btn--primary"
            onClick={() => {
              open({ what: 'add', unit });
            }}
          >
            {t('Засвар нэмэх')}
          </button>
        )}
      </div>
      {!unit && (
        <div className="nm-toolbar">
          <div className="nm-segmented" role="group" aria-label={t('Төлөвөөр шүүх')}>
            {FILTERS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={state === key}
                onClick={() => {
                  setState(key);
                }}
              >
                {label}
                {key !== '' && counts && <span className="nm-count">{counts[key]}</span>}
              </button>
            ))}
          </div>
          <input
            className="nm-input ar-units__search"
            type="search"
            placeholder={t('Машин, засварын нэр')}
            aria-label={t('Засвар хайх')}
            maxLength={100}
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
            }}
          />
        </div>
      )}
      <div className="units-page__table">
        <div className="units-page__msg">
          <ListState
            block={block}
            loading={list === null}
            failed={failed}
            forbidden={t('Засварыг машин тохируулах эрхтэй хүн харна')}
            retry={reload}
          />
          {notice && (
            <p className="nm-muted" role="status">
              {notice}
            </p>
          )}
          {ready && list.data.length === 0 && (
            <p className="nm-muted">
              {filtered
                ? t('Тохирох засвар алга.')
                : t(
                    'Засвар үйлчилгээ алга. Тос солих, үзлэгийн давтамжийг гүйлт, мото цаг эсвэл сараар оруулбал дөхөх, хэтрэхэд и-мэйлээр сануулна.',
                  )}
            </p>
          )}
        </div>
        {ready && list.data.length > 0 && (
          <>
            <MaintenanceTable
              plans={list.data}
              showUnit={!unit}
              onDone={(plan) => {
                open({ what: 'done', plan });
              }}
              onEdit={(plan) => {
                open({ what: 'edit', plan });
              }}
            />
            <p className="nm-muted units-page__msg mnt-note">
              {t('Гүйлт, мото цаг нь өчигдрийг дуустал, тайлангийнхтай ижил тооцоотой.')}
            </p>
          </>
        )}
        {ready && list.next !== null && (
          <div className="au-more units-page__msg">
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm"
              disabled={paging.busy}
              onClick={() => void more(list)}
            >
              {paging.busy ? t('Ачаалж байна…') : t('Дараагийнхыг харах')}
            </button>
            {paging.error !== '' && <span role="alert">{paging.error}</span>}
          </div>
        )}
        {ready && unit && (
          <MaintenanceHistory
            unitId={unit.id}
            version={version}
            onChanged={() => {
              setNotice('');
              reload();
            }}
            onError={handle}
          />
        )}
      </div>
      {editing && (
        <MaintenanceDialog
          key={editing.what}
          editing={editing}
          today={today}
          onSaved={(text) => {
            setEditing(null);
            setNotice(text);
            reload();
          }}
          onClose={() => {
            setEditing(null);
          }}
          onDelete={(p) => {
            setEditing(null);
            setAsking(p);
          }}
          onError={handle}
        />
      )}
      {asking && (
        <Confirm
          title={t('«{0}» устгах уу?', asking.name)}
          text={t('{0} машинд цаашид сануулахгүй. Хийсэн засварын түүх нь үлдэнэ.', asking.unit.name)}
          action={t('Устгах')}
          run={() => deletePlan(asking.id)}
          onDone={() => {
            setAsking(null);
            setNotice('');
            reload();
          }}
          onClose={() => {
            setAsking(null);
          }}
          onError={handle}
        />
      )}
    </div>
  );
}
