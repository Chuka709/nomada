'use client';
// Харилцагчийн хүсэлт: хариу хүлээж буй нь яаралтай, удаан хүлээснээрээ.
import Link from 'next/link';
import { useCallback, useState } from 'react';
import { useLoad } from '@/lib/use-load';
import { Problem } from '@/ui/Problem';
import { whenText } from '@/ui/when';
import { listTickets, waited } from './tickets-api';
import { CATEGORY_LABEL, TICKET_STATUSES, type TicketStatus } from './ticket-text';

const VIEWS: Record<TicketStatus, string> = {
  open: 'Хариу хүлээж буй',
  answered: 'Хариулсан',
  closed: 'Дууссан',
};

export function TicketsView() {
  const [view, setView] = useState<TicketStatus>('open');
  const load = useCallback(async () => ({ view, items: await listTickets(view), now: new Date() }), [view]);
  const { data, error, reload } = useLoad(load);
  return (
    <div className="ad-page">
      <header className="ad-head">
        <div>
          <h1>Дэмжлэгийн хүсэлт</h1>
          <p className="nm-muted">Харилцагчийн хэрэглэгч вэбээс бичсэн. Хариулахад и-мэйлээр мэдэгдэнэ.</p>
        </div>
      </header>
      <div className="ad-filter">
        <div className="nm-segmented" role="group" aria-label="Төлөв">
          {TICKET_STATUSES.map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              onClick={() => {
                setView(v);
              }}
            >
              {VIEWS[v]}
            </button>
          ))}
        </div>
      </div>
      {error && <Problem text={error} onRetry={reload} />}
      {!data && !error && (
        <p className="nm-muted" role="status">
          Ачаалж байна…
        </p>
      )}
      {data?.items.length === 0 && (
        <div className="nm-empty">
          <p>{view === 'open' ? 'Хариу хүлээж буй хүсэлт алга' : 'Хүсэлт алга'}</p>
        </div>
      )}
      {data && data.items.length > 0 && (
        <section className="ad-section" aria-label={VIEWS[view]}>
          <ul className="ad-requests">
            {data.items.map((t) => (
              <li key={t.id}>
                <div>
                  <p>
                    {t.urgent && <span className="ad-warn">Яаралтай · </span>}
                    <Link href={`/support/${t.id}`} className="ad-link">
                      {t.subject}
                    </Link>
                  </p>
                  <p className="nm-muted">
                    №{t.number} · {t.tenant_name} · {t.user_name} · {CATEGORY_LABEL[t.category]}
                  </p>
                </div>
                <p className="nm-num nm-muted">
                  {t.waiting_since ? `${waited(t.waiting_since, data.now)} хүлээсэн` : whenText(t.last_at, data.now)}
                </p>
              </li>
            ))}
          </ul>
          {data.items.length === 200 && <p className="nm-muted">Эхний 200 хүсэлт харагдаж байна</p>}
        </section>
      )}
    </div>
  );
}
