// Диспетчертэй бичилцэх төлөв (ADR-0022 §6). Илгээх нь `queue.ts`-ээр (сүлжээгүй ч бичнэ); энд ирсэн мессеж, уншсан тэмдэг.
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, type ChatMessage, listMessages, readMessages } from './api';
import { capabilities } from './capabilities';
import { EMPTY, lastFromStaff, lastSeq, loadThread, mergeThread, saveThread, type Thread } from './chat-list';
import { connectSignals } from './realtime';
import { onDelivered, useWork } from './work';
import { t as tr } from '@/i18n/t';

const POLL_LIVE_MS = 60_000;
const POLL_MS = 20_000;

export interface Chat {
  /** `null` — хараахан нэг ч удаа ачаалагдаагүй. */
  thread: Thread | null;
  unread: number;
  error: ApiError | null;
  /** Дэлгэц дээр харагдсан: уншсанд тооцно. */
  seen: () => void;
  loadOlder: () => Promise<void>;
}
const Context = createContext<Chat | null>(null);

export function ChatProvider({ driver, children }: { driver: string; children: ReactNode }) {
  const { sync } = useWork();
  const [thread, setThread] = useState<Thread | null>(null);
  const [unread, setUnread] = useState(0);
  const [error, setError] = useState<ApiError | null>(null);
  const current = useRef<Thread | null>(null);
  const alive = useRef(true);
  const marking = useRef(0);

  const put = useCallback(
    (t: Thread) => {
      if (!alive.current) return;
      current.current = t;
      setThread(t);
      // Хуулбар нь тав тухын зүйл: бичигдэхгүй бол дараа нь серверээс уншина.
      void saveThread(driver, t).catch(() => undefined);
    },
    [driver],
  );
  const pull = useCallback(async () => {
    try {
      for (;;) {
        const old = current.current;
        const p = await listMessages(old && old.messages.length > 0 ? { after: lastSeq(old) } : {});

        if (!alive.current) return;
        const base = current.current ?? EMPTY;
        const next = mergeThread(base.messages.length > 0 ? base : { ...base, older: p.more }, {
          messages: p.data,
          read: p.read,
        });
        put(next);
        setUnread(lastFromStaff(next) <= next.read.driver ? 0 : p.unread);
        // Хоосноос эхэлсэн бол `more` нь өмнөх мессеж байгааг хэлнэ.
        if (!old || old.messages.length === 0 || !p.more) break;
      }
      setError(null);
    } catch (err) {
      const e = err instanceof ApiError ? err : new ApiError('server', tr('Чатыг ачаалж чадсангүй'));

      if (!alive.current) return;
      setError(e);
      // Нэвтрэлт, эрхийг нэг газар шийднэ (`work.tsx`).
      if (e.kind === 'signed_out' || e.kind === 'blocked') void sync();
    }
  }, [put, sync]);

  useEffect(() => {
    alive.current = true;
    const life = { live: false, closed: false, connecting: false };
    let close: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running: Promise<void> | null = null;
    let again = false;
    // Нэг зэрэг нэг л уншилт; хооронд нь ирсэн дохио дараагийн нэг уншилт болно.
    const go = () => {
      clearTimeout(timer);
      if (life.closed) return;
      if (running) {
        again = true;
        return;
      }
      running = pull().finally(() => {
        running = null;
        if (again) {
          again = false;
          go();
        } else if (!life.closed) timer = setTimeout(tick, life.live ? POLL_LIVE_MS : POLL_MS);
      });
    };
    const connect = async () => {
      if (close || life.connecting || life.closed) return;
      life.connecting = true;
      try {
        const off = await connectSignals(go, (live) => {
          const back = live && !life.live;
          life.live = live;
          if (back) go();
        });
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- await-ийн хооронд хаагдсан байж болно
        if (life.closed) off();
        else close = off;
      } catch {
        // Дараагийн ээлжээр дахин оролдоно; тэр хүртэл асуулга ажиллана.
      } finally {
        life.connecting = false;
      }
    };
    const tick = () => {
      if (!capabilities.visible()) {
        timer = setTimeout(tick, POLL_LIVE_MS);
        return;
      }
      void connect();
      go();
    };
    void loadThread(driver)
      .catch(() => null)
      .then((saved) => {
        if (life.closed) return;
        if (saved && !current.current) {
          current.current = saved;
          setThread(saved);
        }
        tick();
      });
    const offWake = capabilities.onWake(tick);
    const offDelivered = onDelivered((m) => {
      const t = current.current;
      // Завсарт нь диспетчерийн мессеж орсон бол алгасалгүй нөхөж уншина.
      if (t && m.seq <= lastSeq(t) + 1) put(mergeThread(t, { messages: [m] }));
      else go();
    });
    return () => {
      alive.current = false;
      life.closed = true;
      clearTimeout(timer);
      offWake();
      offDelivered();
      close?.();
    };
  }, [driver, pull, put]);

  const seen = useCallback(() => {
    const t = current.current;
    if (!t || !capabilities.visible()) return;
    const last = lastFromStaff(t);
    if (last <= t.read.driver || last <= marking.current) return;
    marking.current = last;
    readMessages(last).then(
      () => {
        marking.current = 0;
        if (!alive.current || !current.current) return;
        const next = mergeThread(current.current, { messages: [], read: { driver: last, staff: 0 } });
        put(next);
        if (lastFromStaff(next) <= last) setUnread(0);
      },
      () => {
        // Дараагийн шинэчлэлтээр дахин оролдоно.
        marking.current = 0;
      },
    );
  }, [put]);
  const loadOlder = useCallback(async () => {
    const first = current.current?.messages[0]?.seq;
    if (first === undefined) return;
    const p = await listMessages({ before: first });
    if (current.current) put({ ...mergeThread(current.current, { messages: p.data, read: p.read }), older: p.more });
  }, [put]);

  const value = useMemo(() => ({ thread, unread, error, seen, loadOlder }), [thread, unread, error, seen, loadOlder]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useChat(): Chat {
  const c = useContext(Context);
  if (!c) throw new Error('ChatProvider');
  return c;
}
export type { ChatMessage };
