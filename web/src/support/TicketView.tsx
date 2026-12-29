'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { ListState } from '@/users/ListState';
import { closeTicket, getTicket, markRead, postMessage, STATUS_LABEL, type TicketDetail } from './support-api';
import { ReplyBox, Thread } from './Thread';
import { CATEGORY_LABEL } from './ticket-text';

/** Нээлттэй хуудсанд хариу өөрөө гарч ирнэ. */
const POLL_MS = 30_000;

export function TicketView({ id }: { id: string }) {
  const { block, handle } = useSettingsErrors();
  const [ticket, setTicket] = useState<{ t: TicketDetail; now: Date } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);

  const show = useCallback((t: TicketDetail) => {
    // Хоцорсон хуучин хариу шинийг дарахгүй.
    setTicket((old) => (old && old.t.messages.length > t.messages.length ? old : { t, now: new Date() }));
    setFailed(null);
    if (t.unread) markRead(t.id).catch(() => undefined);
  }, []);
  const load = useCallback(
    () =>
      getTicket(id).then(show, (err: unknown) => {
        setFailed(handle(err));
      }),
    [id, show, handle],
  );
  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [load]);

  const back = (
    <Link href="/support" className="nm-btn nm-btn--ghost nm-btn--sm sup__back">
      ← Бүх хүсэлт
    </Link>
  );
  if (!ticket) {
    return (
      <div className="sup">
        {back}
        <ListState
          block={block}
          loading={!failed}
          failed={failed ? { text: failed, forbidden: false } : null}
          forbidden=""
          retry={() => void load()}
        />
      </div>
    );
  }
  const { t, now } = ticket;
  return (
    <div className="sup">
      {back}
      <header className="sup__head">
        <div>
          <h1>{t.subject}</h1>
          <p className="nm-muted">
            №{t.number} · {CATEGORY_LABEL[t.category]}
            {t.urgent && ' · Яаралтай'} · <span className={`sup__status is-${t.status}`}>{STATUS_LABEL[t.status]}</span>
          </p>
        </div>
        {t.status !== 'closed' && (
          <button
            type="button"
            className="nm-btn nm-btn--secondary"
            disabled={closing}
            onClick={() => {
              setClosing(true);
              setError(null);
              closeTicket(t.id)
                .then(show, (err: unknown) => {
                  setError(handle(err));
                })
                .finally(() => {
                  setClosing(false);
                });
            }}
          >
            Асуудал шийдэгдсэн
          </button>
        )}
      </header>
      {error && (
        <p className="nm-field__error" role="alert">
          {error}
        </p>
      )}
      <Thread messages={t.messages.map((m) => ({ ...m, at: m.created_at }))} now={now} />
      <ReplyBox
        label={t.status === 'closed' ? 'Дахин бичвэл хүсэлт нээгдэнэ' : 'Нэмж бичих'}
        action="Илгээх"
        send={async (d) => {
          show(await postMessage(t.id, d));
        }}
        onError={handle}
      />
    </div>
  );
}
