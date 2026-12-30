'use client';
import { t as tr } from '@/i18n/t';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { whenText } from '@/ui/when';
import { ListState } from '@/users/ListState';
import { NewTicketDialog } from './NewTicketDialog';
import { listTickets, STATUS_LABEL, type TicketPage } from './support-api';
import { SupportTabs } from './SupportTabs';
import { CATEGORY_LABEL } from './ticket-text';

export function TicketList({ statusUrl }: { statusUrl: string | null }) {
  const router = useRouter();
  const { block, handle } = useSettingsErrors();
  const [page, setPage] = useState<(TicketPage & { now: Date }) | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [writing, setWriting] = useState(false);

  const load = useCallback(
    async (after: string | null) => {
      setBusy(true);
      try {
        const p = await listTickets(after);
        setPage((old) => ({ ...p, data: after && old ? [...old.data, ...p.data] : p.data, now: new Date() }));
        setFailed(null);
      } catch (err) {
        setFailed(handle(err));
      }
      setBusy(false);
    },
    [handle],
  );
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- эхний ачаалалт
    void load(null);
  }, [load]);

  return (
    <div className="sup">
      <SupportTabs current="tickets" statusUrl={statusUrl} />
      <header className="sup__head">
        <div>
          <h1>{tr('Дэмжлэг')}</h1>
          <p className="nm-muted">{tr('Асуулт, доголдол, саналаа бичээрэй. Хариу ирэхэд и-мэйлээр мэдэгдэнэ.')}</p>
        </div>
        <button
          type="button"
          className="nm-btn nm-btn--primary"
          onClick={() => {
            setWriting(true);
          }}
        >
          {tr('Дэмжлэгт бичих')}
        </button>
      </header>
      {!page && (
        <ListState
          block={block}
          loading={!failed}
          failed={failed ? { text: failed, forbidden: false } : null}
          forbidden=""
          retry={() => void load(null)}
        />
      )}
      {page?.data.length === 0 && (
        <div className="nm-empty">
          <strong>{tr('Одоогоор хүсэлт алга')}</strong>
          <p>{tr('Бичсэн хүсэлт, хариу нь энд хадгалагдана.')}</p>
        </div>
      )}
      {page && page.data.length > 0 && (
        <ul className="sup__list">
          {page.data.map((t) => (
            <li key={t.id}>
              <Link href={`/support/${t.id}`} className={t.unread ? 'is-unread' : undefined}>
                <span className="sup__subject">{t.subject}</span>
                <span className={`sup__status is-${t.status}`}>
                  {t.unread ? tr('Шинэ хариу') : STATUS_LABEL[t.status]}
                </span>
                <span className="sup__meta">
                  №{t.number} · {CATEGORY_LABEL[t.category]}
                  {t.urgent && tr(' · Яаралтай')}
                  {!t.mine && ` · ${t.author}`}
                </span>
                <time className="sup__when nm-num" dateTime={t.last_at}>
                  {whenText(t.last_at, page.now)}
                </time>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {page && failed && (
        <p className="nm-field__error" role="alert">
          {failed}
        </p>
      )}
      {page?.next_cursor && (
        <button
          type="button"
          className="nm-btn nm-btn--secondary sup__more"
          disabled={busy}
          onClick={() => void load(page.next_cursor)}
        >
          {tr('Өмнөхийг харах')}
        </button>
      )}
      {writing && (
        <NewTicketDialog
          onError={handle}
          onClose={() => {
            setWriting(false);
          }}
          onDone={(t) => {
            router.push(`/support/${t.id}`);
          }}
        />
      )}
    </div>
  );
}
