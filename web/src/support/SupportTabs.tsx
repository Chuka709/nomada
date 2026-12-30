'use client';
import { t } from '@/i18n/t';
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
    <nav className="sup-tabs" aria-label={t('Дэмжлэг')}>
      <Link href="/support/help" aria-current={current === 'help' ? 'page' : undefined}>
        {t('Тусламж')}
      </Link>
      <Link href="/support" aria-current={current === 'tickets' ? 'page' : undefined}>
        {t('Миний хүсэлт')}
      </Link>
      <Link href="/support/news" aria-current={current === 'news' ? 'page' : undefined}>
        {t('Шинэ мэдээ')}
        {unread > 0 && current !== 'news' && (
          <span className="nm-navcount" aria-label={t('{0} шинэ', String(unread))}>
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </Link>
      {statusUrl && (
        <a href={statusUrl} target="_blank" rel="noreferrer">
          <span>
            {t('Системийн төлөв')} <span aria-hidden="true">↗</span>
          </span>
        </a>
      )}
    </nav>
  );
}
