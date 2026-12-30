'use client';
import { t } from '@/i18n/t';
import { useCallback, useEffect, useState } from 'react';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { dateTime, userZone } from '@/ui/zone';
import { ListState } from '@/users/ListState';
import { AnnouncementBody } from './AnnouncementBody';
import { KIND_LABEL, workText } from './announcement-text';
import { type Announcement, listAnnouncements } from './announcements-api';
import { readNews } from './news-store';

export function NewsList() {
  const { block, handle } = useSettingsErrors();
  const [items, setItems] = useState<Announcement[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const list = await listAnnouncements();
      setItems(list);
      setFailed(null);
      // «Шинэ» тэмдэг энэ удаад хэвээр, дараагийн удаад арилна.
      const ids = list.filter((a) => a.unread).map((a) => a.id);
      if (ids.length > 0) void readNews(ids);
    } catch (err) {
      setFailed(handle(err));
    }
  }, [handle]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- эхний ачаалалт
    void load();
  }, [load]);

  if (!items)
    return (
      <ListState
        block={block}
        loading={!failed}
        failed={failed ? { text: failed, forbidden: false } : null}
        forbidden=""
        retry={() => void load()}
      />
    );
  if (items.length === 0)
    return (
      <div className="nm-empty">
        <strong>{t('Одоогоор мэдээ алга')}</strong>
        <p>{t('Nomada-д шинэ зүйл нэмэгдэх, засвар хийхээс өмнө энд бичнэ.')}</p>
      </div>
    );
  return (
    <ol className="news">
      {items.map((a) => (
        <li key={a.id}>
          <div className="news__when">
            <time className="nm-num" dateTime={a.published_at}>
              {dateTime(Date.parse(a.published_at), userZone()).slice(0, 10)}
            </time>
            <span>{KIND_LABEL[a.kind]}</span>
          </div>
          <article aria-label={a.title}>
            <h2>
              {a.title}
              {a.unread && <span className="news__new">{t('Шинэ#мэдээ')}</span>}
            </h2>
            {a.work_from && a.until && <p className="news__work nm-num">{workText(a.work_from, a.until)}</p>}
            <AnnouncementBody text={a.body} />
          </article>
        </li>
      ))}
    </ol>
  );
}
