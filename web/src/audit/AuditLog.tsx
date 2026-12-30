'use client';

// Тохиргоо → Үйлдлийн бүртгэл (M09): хэн, хэзээ, юуг өөрчилсөн, ямар файл татсан. Зөвхөн уншина.
import { t as tr } from '@/i18n/t';
import { useEffect, useState } from 'react';
import { GeofencesError } from '@/geofences/geofence-api';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { userZone } from '@/ui/zone';
import { ListState } from '@/users/ListState';
import { listUsers, type User } from '@/users/users-api';
import { type AuditEntry, type AuditFilter, DAYS, listAudit, NO_FILTER } from './audit-api';
import {
  ACTOR_KINDS,
  actionText,
  actorText,
  byDay,
  dayTitle,
  type Line,
  lines,
  OBJECT_LABEL,
  objectName,
} from './audit-text';

const SHOWN = 4;
const IDLE = { busy: false, error: '' };
interface List {
  data: AuditEntry[];
  next: string | null;
  tz: string;
  at: number;
}

export default function AuditLog() {
  const { block, handle } = useSettingsErrors();
  const [filter, setFilter] = useState<AuditFilter>(NO_FILTER);
  const [query, setQuery] = useState('');
  const [version, setVersion] = useState(0);
  const [list, setList] = useState<List | null>(null);
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [more, setMore] = useState<{ busy: boolean; error: string }>(IDLE);

  useEffect(() => {
    listUsers().then(setUsers, () => undefined); // Шүүлтийн жагсаалт: алдааг бүртгэл өөрөө хэлнэ.
  }, []);
  useEffect(() => {
    const t = setTimeout(() => {
      setFilter((f) => (f.q === query ? f : { ...f, q: query }));
    }, 300);
    return () => {
      clearTimeout(t);
    };
  }, [query]);
  useEffect(() => {
    let cancelled = false;
    listAudit(filter).then(
      (p) => {
        if (cancelled) return;
        setList({ data: p.data, next: p.next_cursor, tz: userZone(), at: Date.now() });
        setFailed(null);
        setMore(IDLE);
      },
      (err: unknown) => {
        if (!cancelled)
          setFailed({ text: handle(err), forbidden: err instanceof GeofencesError && err.status === 403 });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [filter, version, handle]);

  const patch = (p: Partial<AuditFilter>) => {
    setFilter((f) => ({ ...f, ...p }));
  };
  const loadMore = async (from: List) => {
    setMore({ busy: true, error: '' });
    try {
      const p = await listAudit(filter, from.next);
      // Энэ хооронд шүүлт солигдсон бол хуучин хуудсыг залгахгүй.
      setList((now) => (now === from ? { ...from, data: [...from.data, ...p.data], next: p.next_cursor } : now));
      setMore(IDLE);
    } catch (err) {
      setMore({ busy: false, error: handle(err) });
    }
  };
  const filtered = filter.actor !== '' || filter.type !== '' || filter.q.trim() !== '';

  return (
    <section className="settings-main" aria-labelledby="au-title">
      <header className="settings-main__head">
        <div>
          <h1 id="au-title">{tr('Үйлдлийн бүртгэл')}</h1>
          <p className="nm-muted">
            {tr(
              'Байгууллагын тохиргоог хэн, хэзээ, хэрхэн өөрчилсөн, ямар тайлан татсан. Бичлэгийг 1 жил хадгална, засах, устгах боломжгүй. Утас, нууц түлхүүр зэргийн утгыг хадгалахгүй, зөвхөн өөрчилснийг тэмдэглэнэ.',
            )}
          </p>
        </div>
      </header>
      {!block && !failed?.forbidden && (
        <div className="au-filters" role="search">
          <input
            type="search"
            className="nm-input"
            placeholder={tr('Нэрээр хайх')}
            aria-label={tr('Өөрчилсөн зүйлийн нэрээр хайх')}
            maxLength={100}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
            }}
          />
          <select
            className="nm-select"
            aria-label={tr('Хэн')}
            value={filter.actor}
            onChange={(e) => {
              patch({ actor: e.target.value });
            }}
          >
            <option value="">{tr('Бүх хүн')}</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.display_name || u.email}
              </option>
            ))}
            {ACTOR_KINDS.map(([k, label]) => (
              <option key={k} value={`kind:${k}`}>
                {label}
              </option>
            ))}
          </select>
          <select
            className="nm-select"
            aria-label={tr('Юуг')}
            value={filter.type}
            onChange={(e) => {
              patch({ type: e.target.value });
            }}
          >
            <option value="">{tr('Бүх төрөл')}</option>
            <option value="action:export">{tr('Татсан файл')}</option>
            {Object.entries(OBJECT_LABEL).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
          <select
            className="nm-select"
            aria-label={tr('Хугацаа')}
            value={filter.days}
            onChange={(e) => {
              patch({ days: DAYS.find((d) => String(d) === e.target.value) ?? 30 });
            }}
          >
            {DAYS.map((d) => (
              <option key={d} value={d}>
                {d === 0 ? tr('Бүх хугацаа') : tr('Сүүлийн {0} хоног', String(d))}
              </option>
            ))}
          </select>
        </div>
      )}
      <ListState
        block={block}
        loading={list === null}
        failed={failed}
        forbidden={tr('Үйлдлийн бүртгэлийг байгууллагын эзэн харна')}
        retry={() => {
          setVersion((v) => v + 1);
        }}
      />
      {!block && !failed && list !== null && (
        <>
          {list.data.length === 0 && (
            <div className="nm-empty">
              <p className="nm-strong">{tr('Бичлэг алга')}</p>
              <p className="nm-muted">
                {filtered
                  ? tr('Шүүлтээ өөрчилж үзнэ үү.')
                  : tr('Энэ хугацаанд хэн ч тохиргоо өөрчлөөгүй, файл татаагүй байна.')}
              </p>
            </div>
          )}
          {byDay(list.data, list.tz).map((d) => (
            <section key={d.day} className="au-day" aria-label={dayTitle(d.day, list.tz, list.at)}>
              <h2>{dayTitle(d.day, list.tz, list.at)}</h2>
              <ol>
                {d.entries.map(({ e, time }) => (
                  <Entry key={e.id} e={e} time={time} tz={list.tz} />
                ))}
              </ol>
            </section>
          ))}
          {list.next !== null && (
            <div className="au-more">
              <button
                type="button"
                className="nm-btn nm-btn--secondary nm-btn--sm"
                disabled={more.busy}
                onClick={() => void loadMore(list)}
              >
                {more.busy ? tr('Ачаалж байна…') : tr('Өмнөхийг харах')}
              </button>
              {more.error !== '' && <span role="alert">{more.error}</span>}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Entry({ e, time, tz }: { e: AuditEntry; time: string; tz: string }) {
  const [all, setAll] = useState(false);
  const rows = lines(e, tz);
  const shown = all ? rows : rows.slice(0, rows.length === SHOWN + 1 ? rows.length : SHOWN);
  return (
    <li className="au-item">
      <time className="nm-num" dateTime={e.at}>
        {time}
      </time>
      <div className="au-item__body">
        <p className="au-item__title">
          <span className="nm-muted">{OBJECT_LABEL[e.object.type] ?? e.object.type}</span>
          {e.object.name && <span className="nm-strong">{objectName(e.object)}</span>}
          <span className={`au-act is-${e.action}`}>{actionText(e)}</span>
        </p>
        {shown.length > 0 && (
          <dl className="au-lines">
            {shown.map((l, i) => (
              <ChangeRow key={`${l.label}-${String(i)}`} l={l} />
            ))}
          </dl>
        )}
        {shown.length < rows.length && (
          <button
            type="button"
            className="au-all"
            onClick={() => {
              setAll(true);
            }}
          >
            {tr('Бусад {0} талбар', rows.length - shown.length)}
          </button>
        )}
      </div>
      <p className="au-item__who">{actorText(e.actor)}</p>
    </li>
  );
}

function ChangeRow({ l }: { l: Line }) {
  return (
    <div>
      <dt>{l.label}</dt>
      <dd>
        {l.value && (
          <>
            {l.value.from !== null && (
              <>
                <del>{l.value.from}</del>
                <span aria-hidden="true"> → </span>
              </>
            )}
            <span>{l.value.to}</span>
          </>
        )}
        {l.added && <span className="au-add">{tr('Нэмсэн: {0}', l.added)}</span>}
        {l.removed && <span className="au-del">{tr('Хассан: {0}', l.removed)}</span>}
        {!l.value && !l.added && !l.removed && <span className="nm-muted">{tr('өөрчилсөн')}</span>}
      </dd>
    </div>
  );
}
