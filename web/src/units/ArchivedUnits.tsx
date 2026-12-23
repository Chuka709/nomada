'use client';
// Архивласан машинууд (M06, ADR-0024): хайх, сэргээх, буруу нэмснийг 24 цагт устгах.
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { GeofencesError } from '@/geofences/geofence-api';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { Confirm } from '@/ui/dialogs';
import { UnitBadge } from '@/ui/UnitBadge';
import { ListState } from '@/users/ListState';
import {
  type ArchivedUnit,
  canDelete,
  DELETE_TEXT,
  deleteUnit,
  listArchived,
  RESTORE_TEXT,
  restoreUnit,
} from './archive-api';
import { iconOf } from './unit-info';

interface List {
  data: ArchivedUnit[];
  next: string | null;
  at: number;
}

export default function ArchivedUnits() {
  const { block, handle } = useSettingsErrors();
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [version, setVersion] = useState(0);
  const [list, setList] = useState<List | null>(null);
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const [more, setMore] = useState({ busy: false, error: '' });
  const [asking, setAsking] = useState<{ unit: ArchivedUnit; what: 'restore' | 'delete' } | null>(null);
  const [done, setDone] = useState<{ unit: ArchivedUnit; device: boolean } | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setQ(typed);
    }, 300);
    return () => {
      clearTimeout(t);
    };
  }, [typed]);
  useEffect(() => {
    let cancelled = false;
    listArchived(q).then(
      (p) => {
        if (cancelled) return;
        setList({ data: p.data, next: p.next_cursor, at: Date.now() });
        setFailed(null);
        setMore({ busy: false, error: '' });
      },
      (err: unknown) => {
        if (!cancelled)
          setFailed({ text: handle(err), forbidden: err instanceof GeofencesError && err.status === 403 });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [q, version, handle]);

  const loadMore = async (from: List) => {
    setMore({ busy: true, error: '' });
    try {
      const p = await listArchived(q, from.next);
      setList((now) => (now === from ? { ...from, data: [...from.data, ...p.data], next: p.next_cursor } : now));
      setMore({ busy: false, error: '' });
    } catch (err) {
      setMore({ busy: false, error: handle(err) });
    }
  };
  const drop = (id: string) => {
    setAsking(null);
    setList((now) => now && { ...now, data: now.data.filter((u) => u.id !== id) });
  };

  return (
    <div className="units-page">
      <div className="nm-pagehead">
        <h1>
          <span className="nm-crumbs" aria-label="Зам">
            <Link href="/units">Машинууд</Link>
            <span aria-hidden="true">/</span>
          </span>{' '}
          Архив
        </h1>
      </div>
      <div className="nm-toolbar">
        <input
          className="nm-input ar-units__search"
          type="search"
          placeholder="Нэр, улсын дугаар"
          aria-label="Архиваас хайх"
          maxLength={100}
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
          }}
        />
      </div>
      <div className="units-page__table">
        {done && (
          <div className="nm-notice nm-notice--info ar-units__done" role="status">
            <div>
              <div className="nm-notice__title">
                <Link href={`/units/${done.unit.id}`}>{done.unit.name}</Link> сэргээгдлээ
              </div>
              {done.device
                ? 'Төхөөрөмж нь буцаж холбогдсон. Жолоочийг дахин онооно уу.'
                : 'Төхөөрөмж холбогдоогүй байна: Тохиргоо → Суурилуулалтаар холбоно уу. Жолоочийг дахин онооно уу.'}
            </div>
          </div>
        )}
        <div className="units-page__msg">
          <ListState
            block={block}
            loading={list === null}
            failed={failed}
            forbidden="Архивыг машин тохируулах эрхтэй хүн харна"
            retry={() => {
              setVersion((v) => v + 1);
            }}
          />
          {!block && !failed && list?.data.length === 0 && (
            <p className="nm-muted">
              {q.trim()
                ? 'Хайлтад тохирох машин архивт алга.'
                : 'Архивласан машин алга. Ашиглахаа больсон машиныг засах хуудаснаас нь архивлавал дараа сараас төлбөрт орохгүй.'}
            </p>
          )}
        </div>
        {!block && !failed && list && list.data.length > 0 && (
          <table className="nm-table" aria-label="Архивласан машинууд">
            <thead>
              <tr>
                <th scope="col">Машин</th>
                <th scope="col">Архивласан</th>
                <th scope="col">
                  <span className="nm-sr">Үйлдэл</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((u) => (
                <tr key={u.id}>
                  <td>
                    <span className="nm-cellmain">
                      <UnitBadge icon={iconOf(u)} color={u.color} size="sm" />
                      <span>
                        {u.name}
                        {u.plate_number && u.plate_number !== u.name ? (
                          <small className="nm-num">{u.plate_number}</small>
                        ) : null}
                      </span>
                    </span>
                  </td>
                  <td className="nm-num">{localDate(u.archived_at)}</td>
                  <td>
                    <span className="ar-units__acts">
                      {canDelete(u.created_at, list.at) && (
                        <button
                          type="button"
                          className="nm-btn nm-btn--ghost nm-btn--sm"
                          aria-label={`${u.name}: устгах`}
                          onClick={() => {
                            setAsking({ unit: u, what: 'delete' });
                          }}
                        >
                          Устгах
                        </button>
                      )}
                      <button
                        type="button"
                        className="nm-btn nm-btn--secondary nm-btn--sm"
                        aria-label={`${u.name}: сэргээх`}
                        onClick={() => {
                          setAsking({ unit: u, what: 'restore' });
                        }}
                      >
                        Сэргээх
                      </button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {!block && !failed && list?.next != null && (
          <div className="au-more units-page__msg">
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm"
              disabled={more.busy}
              onClick={() => void loadMore(list)}
            >
              {more.busy ? 'Ачаалж байна…' : 'Өмнөхийг харах'}
            </button>
            {more.error !== '' && <span role="alert">{more.error}</span>}
          </div>
        )}
      </div>
      {asking?.what === 'restore' && (
        <Confirm
          title={`«${asking.unit.name}» сэргээх үү?`}
          text={RESTORE_TEXT}
          action="Сэргээх"
          tone="primary"
          run={() => restoreUnit(asking.unit.id)}
          onDone={(device) => {
            setDone({ unit: asking.unit, device });
            drop(asking.unit.id);
          }}
          onClose={() => {
            setAsking(null);
          }}
          onError={handle}
        />
      )}
      {asking?.what === 'delete' && (
        <Confirm
          title={`«${asking.unit.name}» устгах уу?`}
          text={DELETE_TEXT}
          action="Устгах"
          run={() => deleteUnit(asking.unit.id)}
          onDone={() => {
            drop(asking.unit.id);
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

function localDate(iso: string): string {
  const d = new Date(iso);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${String(d.getFullYear())}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
