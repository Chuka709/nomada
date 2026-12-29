'use client';
// Зарлал, шинэчлэлийн мэдээ: харилцагчид яг ямар харагдахаар нь жагсааж, ноорогоос нийтэлнэ.
import { useCallback, useState } from 'react';
import { errorText } from '@/lib/api';
import { useLoad } from '@/lib/use-load';
import { Confirm } from '@/ui/dialogs';
import { Problem } from '@/ui/Problem';
import { whenText } from '@/ui/when';
import { AnnouncementBody } from './AnnouncementBody';
import { KIND_LABEL, workText } from './announcement-text';
import {
  type Announcement,
  canEnd,
  deleteAnnouncement,
  endAnnouncement,
  listAnnouncements,
  withdrawAnnouncement,
} from './announcements-api';
import { EditDialog } from './EditDialog';
import { PublishDialog } from './PublishDialog';

type Open =
  { what: 'edit'; item: Announcement | null } | { what: 'publish' | 'end' | 'withdraw' | 'delete'; item: Announcement };

function stateText(a: Announcement, now: Date): string {
  if (a.publish_at === null) return `Ноорог · ${a.updated_by}, ${whenText(a.updated_at, now)}`;
  if (a.state === 'scheduled') return `Товлосон · ${whenText(a.publish_at, now)}-д гарна`;
  return `${a.state === 'ended' ? 'Дууссан' : 'Нийтэлсэн'} · ${whenText(a.publish_at, now)} · ${String(a.readers)} хүн уншсан`;
}

export function AnnouncementsView() {
  const load = useCallback(async () => ({ items: await listAnnouncements(), now: new Date() }), []);
  const { data, error, reload } = useLoad(load);
  const [open, setOpen] = useState<Open | null>(null);
  const close = () => {
    setOpen(null);
  };
  const done = () => {
    close();
    reload();
  };
  const button = (label: string, next: Open, tone = 'ghost') => (
    <button
      type="button"
      className={`nm-btn nm-btn--${tone} nm-btn--sm`}
      aria-label={next.item ? `${label}: ${next.item.title}` : undefined}
      onClick={() => {
        setOpen(next);
      }}
    >
      {label}
    </button>
  );
  return (
    <div className="ad-page">
      <header className="ad-head">
        <div>
          <h1>Зарлал ба шинэчлэл</h1>
          <p className="nm-muted">Бүх харилцагчийн хэрэглэгчид вэбдээ харна. Нийтлэх хүртэл зөвхөн энд байна.</p>
        </div>
        <button
          type="button"
          className="nm-btn nm-btn--primary"
          onClick={() => {
            setOpen({ what: 'edit', item: null });
          }}
        >
          Шинэ зарлал
        </button>
      </header>
      {error && <Problem text={error} onRetry={reload} />}
      {!data && !error && (
        <p className="nm-muted" role="status">
          Ачаалж байна…
        </p>
      )}
      {data?.items.length === 0 && (
        <div className="nm-empty">
          <p>Зарлал алга</p>
        </div>
      )}
      {data && data.items.length > 0 && (
        <ul className="ann-list">
          {data.items.map((a) => (
            <li key={a.id} className={`is-${a.state}`}>
              <div className="ann-list__meta">
                <p>
                  <b>{KIND_LABEL[a.kind]}</b> · {stateText(a, data.now)}
                </p>
                <div>
                  {(a.state === 'draft' || a.state === 'scheduled') && (
                    <>
                      {a.state === 'draft' && button('Устгах', { what: 'delete', item: a })}
                      {button('Засах', { what: 'edit', item: a })}
                      {button(
                        a.state === 'draft' ? 'Нийтлэх' : 'Цаг солих',
                        { what: 'publish', item: a },
                        a.state === 'draft' ? 'secondary' : 'ghost',
                      )}
                    </>
                  )}
                  {canEnd(a, data.now.getTime()) && button('Одоо дуусгах', { what: 'end', item: a })}
                  {a.state === 'live' && button('Засах', { what: 'edit', item: a })}
                  {a.state !== 'draft' && button('Буцааж авах', { what: 'withdraw', item: a })}
                </div>
              </div>
              <h2>{a.title}</h2>
              {a.until && (
                <p className="nm-num ad-warn">
                  {a.work_from ? workText(a.work_from, a.until) : `${whenText(a.until, data.now)} хүртэл`}
                </p>
              )}
              <AnnouncementBody text={a.body} />
            </li>
          ))}
        </ul>
      )}
      {open?.what === 'edit' && <EditDialog item={open.item} onClose={close} onDone={done} />}
      {open?.what === 'publish' && <PublishDialog item={open.item} onClose={close} onDone={done} />}
      {open?.what === 'end' && (
        <Confirm
          title={open.item.work_from ? 'Засвар дууссан' : 'Зарлал дуусгах'}
          text={`«${open.item.title}» дээд талын зурваснаас алга болно. Мэдээний хуудсанд үлдэнэ.`}
          action="Одоо дуусгах"
          tone="primary"
          run={() => endAnnouncement(open.item)}
          onDone={done}
          onClose={close}
          onError={errorText}
        />
      )}
      {open?.what === 'withdraw' && (
        <Confirm
          title="Зарлал буцааж авах"
          text={`«${open.item.title}» харилцагчдад харагдахаа больж, ноорог болно. Дахин нийтэлбэл бүх хүнд шинээр гарна.`}
          action="Буцааж авах"
          run={() => withdrawAnnouncement(open.item.id)}
          onDone={done}
          onClose={close}
          onError={errorText}
        />
      )}
      {open?.what === 'delete' && (
        <Confirm
          title="Ноорог устгах"
          text={`«${open.item.title}» бүрмөсөн устана.`}
          action="Устгах"
          run={() => deleteAnnouncement(open.item.id)}
          onDone={done}
          onClose={close}
          onError={errorText}
        />
      )}
    </div>
  );
}
