'use client';
import Link from 'next/link';
import { useNews } from '@/announcements/news-store';

export function SupportTabs({
  current,
  statusUrl,
}: {
  current: 'help' | 'tickets' | 'news';
  statusUrl: string | null;
}) {
  const { unread } = useNews();
  return (
    <nav className="sup-tabs" aria-label="Дэмжлэг">
      <Link href="/support/help" aria-current={current === 'help' ? 'page' : undefined}>
        Тусламж
      </Link>
      <Link href="/support" aria-current={current === 'tickets' ? 'page' : undefined}>
        Миний хүсэлт
      </Link>
      <Link href="/support/news" aria-current={current === 'news' ? 'page' : undefined}>
        Шинэ мэдээ
        {unread > 0 && current !== 'news' && (
          <span className="nm-navcount" aria-label={`${String(unread)} шинэ`}>
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </Link>
      {statusUrl && (
        <a href={statusUrl} target="_blank" rel="noreferrer">
          <span>
            Системийн төлөв <span aria-hidden="true">↗</span>
          </span>
        </a>
      )}
    </nav>
  );
}
