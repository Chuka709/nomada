'use client';
/* eslint-disable @next/next/no-img-element -- зураг session cookie-той proxy-гоор ирдэг */
import { t as tr } from '@/i18n/t';
import Link from 'next/link';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Avatar } from '@/drivers/Avatar';
import { phoneNumbers } from '@/places/places-api';
import { PhotoViewer } from '@/ui/PhotoViewer';
import {
  type ChatDriver,
  chatFileUrl,
  chatPhotoUrl,
  listMessages,
  markRead,
  type Message,
  type Outgoing,
  type Read,
  sendMessage,
} from './chat-api';
import { announce, CHANGED, TOUCHED } from './chat-events';
import { clock, isLate, mergeMessages, mergeRead, toBlocks } from './chat-list';
import Composer from './Composer';
import { extension, sizeText } from './files';
import { changeOutbox, dropFromOutbox, patchOutbox, type Sending, useOutbox } from './outbox';

interface Thread {
  tz: string;
  driver: ChatDriver;
  messages: Message[];
  /** Өмнөх мессеж серверт бий. */
  older: boolean;
  read: Read;
  /** Нээх үед диспетчерүүдийн уншсан хязгаар: «Шинэ» зураас энд. */
  openedAt: number;
}
const NEAR_PX = 80;

export default function Conversation({
  driver: id,
  onError,
  onBack,
}: {
  driver: string;
  onError: (err: unknown) => string;
  onBack: () => void;
}) {
  const [thread, setThread] = useState<Thread | null>(null);
  const [error, setError] = useState<string | null>(null);
  const outbox = useOutbox(id);
  const [viewing, setViewing] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [below, setBelow] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const current = useRef<Thread | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  /** Дээр нь мессеж нэмэгдэхэд харж байсан газар нь үлдэнэ. */
  const anchor = useRef<number | null>(null);
  const alive = useRef(true);
  const chain = useRef<Promise<void>>(Promise.resolve());

  const put = useCallback((f: (t: Thread) => Thread) => {
    if (!current.current || !alive.current) return;
    current.current = f(current.current);
    setThread(current.current);
  }, []);
  const seen = useCallback(() => {
    const t = current.current;
    const last = t?.messages.findLast((m) => m.sender === 'driver')?.seq ?? 0;
    if (!t || last <= t.read.staff || document.visibilityState !== 'visible' || !atEnd.current) return;
    put((x) => ({ ...x, read: { ...x.read, staff: last } }));
    markRead(id, last).then(
      () => {
        announce(TOUCHED);
        announce(CHANGED);
      },
      () => {
        // Дараагийн шинэчлэлтээр дахин оролдоно.
        put((x) => ({ ...x, read: { ...x.read, staff: t.read.staff } }));
      },
    );
  }, [id, put]);

  /** Шинэ мессежийг дутуугүй нөхөж уншина. */
  const pull = useCallback(async () => {
    try {
      const had = current.current;
      if (!had) {
        const p = await listMessages(id);

        if (!alive.current) return;
        current.current = {
          tz: p.timezone,
          driver: p.driver,
          messages: p.data,
          older: p.more,
          read: p.read,
          openedAt: p.read.staff,
        };
        setThread(current.current);
      } else {
        for (;;) {
          const p = await listMessages(id, { after: current.current?.messages.at(-1)?.seq ?? 0 });
          put((t) => ({
            ...t,
            driver: p.driver,
            messages: mergeMessages(t.messages, p.data),
            read: mergeRead(t.read, p.read),
          }));
          if (p.data.length > 0 && !atEnd.current) setBelow(true);

          if (!p.more || !alive.current) break;
        }
      }
      setError(null);
      setNow(Date.now());
      seen();
    } catch (err) {
      if (alive.current) setError(onError(err));
    }
  }, [id, onError, put, seen]);

  useEffect(() => {
    alive.current = true;
    const go = () => {
      chain.current = chain.current.then(pull);
    };
    go();
    window.addEventListener(CHANGED, go);
    document.addEventListener('visibilitychange', seen);
    return () => {
      alive.current = false;
      window.removeEventListener(CHANGED, go);
      document.removeEventListener('visibilitychange', seen);
    };
  }, [pull, seen]);

  const known = new Set(thread?.messages.map((m) => m.id));
  const sending = outbox.filter((m) => !known.has(m.id));
  const count = (thread?.messages.length ?? 0) + sending.length;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (anchor.current !== null) {
      el.scrollTop = el.scrollHeight - anchor.current;
      anchor.current = null;
    } else if (atEnd.current) el.scrollTop = el.scrollHeight;
  }, [count]);

  const toEnd = () => {
    atEnd.current = true;
    setBelow(false);
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
    seen();
  };
  const loadOlder = () => {
    const first = current.current?.messages[0]?.seq;
    if (first === undefined || loadingOlder || !current.current?.older) return;
    setLoadingOlder(true);
    listMessages(id, { before: first })
      .then(
        (p) => {
          const el = scroller.current;
          if (el) anchor.current = el.scrollHeight - el.scrollTop;
          put((t) => ({ ...t, messages: mergeMessages(p.data, t.messages), older: p.more }));
        },
        (err: unknown) => {
          setError(onError(err));
        },
      )
      .finally(() => {
        setLoadingOlder(false);
      });
  };

  const deliver = (m: Sending) => {
    // Бичсэн дарааллаараа очно: өмнөх нь дуустал хүлээнэ.
    chain.current = chain.current.then(async () => {
      try {
        const done = await sendMessage(id, m);
        put((t) => {
          const last = t.messages.at(-1)?.seq ?? 0;
          // Завсарт нь жолоочийн мессеж орсон бол алгасалгүй нөхөж уншина.
          return done.seq <= last + 1 ? { ...t, messages: mergeMessages(t.messages, [done]) } : t;
        });
        if (alive.current && (current.current?.messages.at(-1)?.seq ?? 0) < done.seq) await pull();
        dropFromOutbox(id, m);
        announce(CHANGED);
      } catch (err) {
        patchOutbox(id, m.id, onError(err));
      }
    });
  };
  const send = (m: Omit<Outgoing, 'id'>) => {
    const item: Sending = {
      ...m,
      id: crypto.randomUUID(),
      uri: m.photo ? URL.createObjectURL(m.photo) : null,
      error: null,
    };
    atEnd.current = true;
    changeOutbox(id, (s) => [...s, item]);
    deliver(item);
  };

  if (!thread) {
    return (
      <section className="chat__thread" aria-label={tr('Яриа')}>
        <p className={error ? 'nm-field__error chat__msg' : 'nm-muted chat__msg'} role={error ? 'alert' : 'status'}>
          {error ?? tr('Ачаалж байна…')}
        </p>
      </section>
    );
  }
  const { driver } = thread;
  const photos = thread.messages.filter((m) => m.photo).map((m) => ({ id: m.id, src: chatPhotoUrl(id, m.id) }));
  const index = photos.findIndex((p) => p.id === viewing);
  const lastStaff = thread.messages.findLast((m) => m.sender === 'staff');
  return (
    <section className="chat__thread" aria-label={tr('Яриа: {0}', driver.name)}>
      <header className="chat__head">
        <button
          type="button"
          className="nm-btn nm-btn--ghost nm-btn--icon chat__back"
          aria-label={tr('Буцах')}
          onClick={onBack}
        >
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
            <path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
        <Avatar driver={driver} />
        <div className="chat__who">
          <h2>
            <Link href={`/drivers?driver=${driver.id}`}>{driver.name}</Link>
          </h2>
          <span className="nm-muted">{driver.unit?.name ?? tr('Машингүй')}</span>
        </div>
        <div className="chat__phones">
          {driver.phone &&
            phoneNumbers(driver.phone).map((p) => (
              <a key={p.href} href={p.href} className="nm-num">
                {p.label}
              </a>
            ))}
        </div>
      </header>
      <div
        ref={scroller}
        className="chat__scroll"
        tabIndex={0}
        role="log"
        aria-label={tr('Мессежүүд')}
        onScroll={(e) => {
          const el = e.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_PX;
          if (atEnd.current) {
            setBelow(false);
            seen();
          }
          if (el.scrollTop < NEAR_PX) loadOlder();
        }}
      >
        <div className="chat__messages">
          {thread.older && (
            <button type="button" className="nm-btn nm-btn--ghost nm-btn--sm chat__older" onClick={loadOlder}>
              {loadingOlder ? tr('Ачаалж байна…') : tr('Өмнөх мессеж')}
            </button>
          )}
          {count === 0 && (
            <p className="nm-muted chat__empty">
              {driver.reachable
                ? tr('Одоогоор бичилцээгүй байна. Эхний мессежээ бичээрэй.')
                : tr('Одоогоор бичилцээгүй байна.')}
            </p>
          )}
          {toBlocks(thread.messages, thread.openedAt, now, thread.tz).map((b) => (
            <div key={b.key}>
              {b.day && <p className="chat__day">{b.day}</p>}
              {b.fresh && <p className="chat__fresh">{tr('Шинэ#олон')}</p>}
              <div className={`chat-block is-${b.sender}`}>
                {b.author && <span className="chat-block__author">{b.author}</span>}
                {b.messages.map((m) => (
                  <Bubble
                    key={m.id}
                    message={m}
                    photo={m.photo ? chatPhotoUrl(id, m.id) : null}
                    href={chatFileUrl(id, m.id)}
                    onPhoto={() => {
                      setViewing(m.id);
                    }}
                  />
                ))}
                <span className="chat-block__meta nm-num">
                  {b.messages.some(isLate)
                    ? lateText(b.messages, thread.tz)
                    : clock(b.messages.at(-1)?.received_at ?? '', thread.tz)}
                  {lastStaff && b.messages.at(-1) === lastStaff && (
                    <> · {lastStaff.seq <= thread.read.driver ? tr('Уншсан') : tr('Уншаагүй#мессеж')}</>
                  )}
                </span>
              </div>
            </div>
          ))}
          {sending.map((m) => (
            <div key={m.id} className="chat-block is-staff">
              <Bubble message={m} photo={m.uri} />
              {m.error === null ? (
                <span className="chat-block__meta">{tr('Илгээж байна…')}</span>
              ) : (
                <span className="chat-block__meta is-error" role="alert">
                  {tr('Илгээгдсэнгүй. {0}', m.error)}
                  <button
                    type="button"
                    className="drv-link"
                    onClick={() => {
                      patchOutbox(id, m.id, null);
                      deliver(m);
                    }}
                  >
                    {tr('Дахин илгээх')}
                  </button>
                  <button
                    type="button"
                    className="drv-link"
                    onClick={() => {
                      dropFromOutbox(id, m);
                    }}
                  >
                    {tr('Болих')}
                  </button>
                </span>
              )}
            </div>
          ))}
        </div>
      </div>
      {below && (
        <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm chat__below" onClick={toEnd}>
          {tr('Шинэ мессеж ↓')}
        </button>
      )}
      {error && (
        <p className="nm-field__error chat__error" role="alert">
          {error}
        </p>
      )}
      {driver.reachable ? (
        <Composer driver={id} onSend={send} onError={onError} />
      ) : (
        <p className="chat__closed">
          {driver.status === 'archived' ? (
            tr('Ажлаас гарсан жолооч. Өмнөх яриа хэвээр үлдэнэ.')
          ) : (
            <>
              {tr('Жолоочийн апп нээгдээгүй тул мессеж хүрэхгүй.')}{' '}
              <Link href={`/drivers?driver=${driver.id}`}>{tr('Аппын эрх нээх')}</Link>
            </>
          )}
        </p>
      )}
      {index >= 0 && (
        <PhotoViewer
          photos={photos}
          index={index}
          name={tr('{0} · Чат', driver.name)}
          onShow={setViewing}
          onClose={() => {
            setViewing(null);
          }}
        />
      )}
    </section>
  );
}

function lateText(messages: readonly Message[], tz: string): string {
  const late = messages.find(isLate) ?? messages[0];
  return late
    ? tr('Сүлжээгүй үед {0}-д бичсэн, {1}-д ирсэн', clock(late.written_at, tz), clock(late.received_at, tz))
    : '';
}

function Bubble({
  message: m,
  photo,
  href,
  onPhoto,
}: {
  message: Pick<Message, 'body' | 'file' | 'order'>;
  photo: string | null;
  /** Файл татах хаяг; илгээж байхад байхгүй. */
  href?: string;
  onPhoto?: () => void;
}) {
  return (
    <div className={photo ? 'chat-bubble has-photo' : 'chat-bubble'}>
      {photo && (
        <button type="button" aria-label={tr('Зураг томруулах')} onClick={onPhoto} disabled={!onPhoto}>
          <img src={photo} alt="" loading="lazy" decoding="async" />
        </button>
      )}
      {m.file && (
        <a className="chat-file" href={href} download={m.file.name}>
          <span className="chat-file__kind">{extension(m.file.name)}</span>
          <span className="chat-file__name">{m.file.name}</span>
          <span className="chat-file__size nm-num">{sizeText(m.file.size)}</span>
        </a>
      )}
      {m.body}
      {m.order && (
        <Link className="chat-order nm-num" href={`/orders?order=${m.order.id}`}>
          {tr('Захиалга № {0}', m.order.number)}
        </Link>
      )}
    </div>
  );
}
