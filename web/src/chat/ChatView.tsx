'use client';
// Чат (M07, ADR-0022 §6): зүүн талд яриа, баруунд нэг жолоочтой бичилцсэн.
import { t as tr } from '@/i18n/t';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Avatar } from '@/drivers/Avatar';
import { listDrivers } from '@/drivers/drivers-api';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { type Chat, listChats } from './chat-api';
import { CHANGED } from './chat-events';
import { shortWhen } from './chat-list';
import Conversation from './Conversation';

/** Үүнээс цөөн яриатай бол бусад жолоочийг хайлгүйгээр доор нь харуулна. */
const FEW = 10;

interface Person {
  id: string;
  name: string;
  photo_id: string | null;
  unit: { name: string } | null;
}

export default function ChatView({ initialDriver }: { initialDriver: string | null }) {
  const { block, handle } = useSettingsErrors();
  const [open, setOpen] = useState(initialDriver);
  const [unread, setUnread] = useState(false);
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [list, setList] = useState<{ data: Chat[]; next: string | null; now: number; tz: string } | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const request = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(q.trim());
    }, 300);
    return () => {
      clearTimeout(t);
    };
  }, [q]);

  const load = useCallback(() => {
    const n = (request.current += 1);
    const current = () => n === request.current;
    void listChats({ unread, q: query }).then(
      async (p) => {
        if (!current()) return;
        setList((old) => {
          // Доош гүйлгэж ачаалсан хуучин яриаг шинэчлэлт хаяхгүй.
          const fresh = new Set(p.data.map((c) => c.driver.id));
          const rest = old && old.data.length > p.data.length ? old.data.filter((c) => !fresh.has(c.driver.id)) : [];
          const keep = p.next_cursor !== null && rest.length > 0;
          return {
            data: keep ? [...p.data, ...rest] : p.data,
            next: keep && old ? old.next : p.next_cursor,
            now: Date.now(),
            tz: p.timezone,
          };
        });
        setError(null);
        // Яриа эхлээгүй жолоочийг ч эндээс олж бичнэ.
        if (unread || (query === '' && (p.next_cursor !== null || p.data.length > FEW))) {
          setPeople([]);
          return;
        }
        const drivers = await listDrivers('active', query, null).catch(() => null);
        if (!drivers || !current()) return;
        const known = new Set(p.data.map((c) => c.driver.id));
        setPeople(
          drivers.data
            .filter((d) => !known.has(d.id))
            .slice(0, 20)
            .map((d) => ({ id: d.id, name: d.name, photo_id: d.photo_id, unit: d.assignment?.unit ?? null })),
        );
      },
      (err: unknown) => {
        if (current()) setError(handle(err));
      },
    );
  }, [unread, query, handle]);
  useEffect(() => {
    // Шүүлтүүр солигдоход өмнөх шүүлтийн мөрүүд үлдэхгүй.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- дараагийн хариу хүртэл
    setList(null);
    load();
    window.addEventListener(CHANGED, load);
    return () => {
      request.current += 1;
      window.removeEventListener(CHANGED, load);
    };
  }, [load]);

  const show = (id: string | null) => {
    setOpen(id);
    window.history.replaceState(null, '', id ? `/chat?driver=${id}` : '/chat');
  };
  if (block) return <TenantBlockedNotice block={block} />;
  return (
    <div className={open ? 'chat is-open' : 'chat'}>
      <section className="chat__list" aria-label={tr('Яриа')}>
        <div className="chat__tools">
          <h1>{tr('Чат')}</h1>
          <div className="nm-segmented" role="group" aria-label={tr('Шүүх')}>
            {[false, true].map((u) => (
              <button
                key={String(u)}
                type="button"
                aria-pressed={unread === u}
                onClick={() => {
                  setUnread(u);
                }}
              >
                {u ? tr('Уншаагүй') : tr('Бүгд')}
              </button>
            ))}
          </div>
          <div className="nm-search">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" />
              <path d="m10.5 10.5 3 3" strokeLinecap="round" />
            </svg>
            <input
              className="nm-input"
              type="search"
              placeholder={tr('Жолооч эсвэл машин')}
              aria-label={tr('Жолооч эсвэл машинаар хайх')}
              maxLength={200}
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
              }}
            />
          </div>
        </div>
        <div className="chat__rows">
          {error && (
            <p className="nm-field__error chat__msg" role="alert">
              {error}
            </p>
          )}
          {!list ? (
            !error && (
              <p className="nm-muted chat__msg" role="status">
                {tr('Ачаалж байна…')}
              </p>
            )
          ) : (
            <>
              {list.data.length > 0 && (
                <ul>
                  {list.data.map((c) => (
                    <li key={c.driver.id}>
                      <Row
                        person={c.driver}
                        selected={open === c.driver.id}
                        onOpen={show}
                        when={shortWhen(c.last.at, list.now, list.tz)}
                        unread={c.unread}
                        text={`${c.last.sender === 'staff' ? tr('Диспетчер: ') : ''}${c.last.photo ? tr('Зураг') : (c.last.file?.name ?? c.last.body ?? '')}`}
                      />
                    </li>
                  ))}
                </ul>
              )}
              {list.next && (
                <button
                  type="button"
                  className="nm-btn nm-btn--ghost chat__more"
                  disabled={more}
                  onClick={() => {
                    const from = list;
                    setMore(true);
                    listChats({ unread, q: query, after: list.next })
                      .then(
                        (p) => {
                          setList((cur) => {
                            if (!cur || cur.next !== from.next) return cur;
                            const known = new Set(cur.data.map((c) => c.driver.id));
                            const next = p.data.filter((c) => !known.has(c.driver.id));
                            return { ...cur, data: [...cur.data, ...next], next: p.next_cursor };
                          });
                        },
                        (err: unknown) => {
                          setError(handle(err));
                        },
                      )
                      .finally(() => {
                        setMore(false);
                      });
                  }}
                >
                  {more ? tr('Ачаалж байна…') : tr('Өмнөх яриа')}
                </button>
              )}
              {people.length > 0 && (
                <>
                  <h2 className="chat__sub">{tr('Яриа эхлээгүй жолооч')}</h2>
                  <ul>
                    {people.map((d) => (
                      <li key={d.id}>
                        <Row person={d} selected={open === d.id} onOpen={show} text="" />
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {list.data.length === 0 && people.length === 0 && (
                <p className="nm-muted chat__msg">
                  {unread
                    ? tr('Уншаагүй мессеж алга.')
                    : query
                      ? tr('Тохирох жолооч алга.')
                      : tr('Жолооч бүртгээгүй байна.')}
                </p>
              )}
            </>
          )}
        </div>
      </section>
      {open ? (
        <Conversation
          key={open}
          driver={open}
          onError={handle}
          onBack={() => {
            show(null);
          }}
        />
      ) : (
        <div className="chat__none">
          <p className="nm-muted">{tr('Зүүн талаас жолооч сонгоно уу')}</p>
        </div>
      )}
    </div>
  );
}

function Row({
  person,
  selected,
  onOpen,
  text,
  when,
  unread = 0,
}: {
  person: Person;
  selected: boolean;
  onOpen: (id: string) => void;
  text: string;
  when?: string;
  unread?: number;
}) {
  return (
    <button
      type="button"
      className={unread > 0 ? 'chat-row is-unread' : 'chat-row'}
      aria-current={selected || undefined}
      onClick={() => {
        onOpen(person.id);
      }}
    >
      <Avatar driver={person} />
      <span className="chat-row__main">
        <span className="chat-row__top">
          <span className="chat-row__name">{person.name}</span>
          {when && <span className="nm-muted nm-num chat-row__when">{when}</span>}
        </span>
        <span className="chat-row__bottom">
          <span className="chat-row__text">{text || (person.unit?.name ?? tr('Машингүй'))}</span>
          {unread > 0 && (
            <span className="nm-navcount chat-count" aria-label={tr('{0} уншаагүй', String(unread))}>
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </span>
      </span>
    </button>
  );
}
