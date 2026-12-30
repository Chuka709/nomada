'use client';
// Дээд цэсний «Дэмжлэг»: уншаагүй хариутай хүсэлт, шинэ мэдээний тоо. Хариу минутаар яарахгүй тул 2 минут тутам асууна.
import { t } from '@/i18n/t';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useNews } from '@/announcements/news-store';
import { countUnreadTickets, READ_EVENT } from './support-api';

const POLL_MS = 120_000;

export function SupportNav({ page }: { page: string }) {
  const [replies, setReplies] = useState(0);
  const { unread: news } = useNews();
  const count = replies + news;
  const label = [
    t('Дэмжлэг'),
    ...(replies > 0 ? [t('{0} шинэ хариу', String(replies))] : []),
    ...(news > 0 ? [t('{0} шинэ мэдээ', String(news))] : []),
  ].join(', ');
  // Шинэ зүйл байвал шууд түүн рүү; үгүй бол энэ хуудсанд тохирох тусламж руу.
  const href = replies > 0 ? '/support' : news > 0 ? '/support/news' : `/support/help?from=${encodeURIComponent(page)}`;
  useEffect(() => {
    let stopped = false;
    const refresh = () => {
      if (document.visibilityState === 'hidden') return;
      countUnreadTickets().then(
        (n) => {
          if (!stopped) setReplies(n);
        },
        // Тоо туслах мэдээлэл: алдааг хуудас өөрөө харуулна.
        () => undefined,
      );
    };
    refresh();
    const timer = setInterval(refresh, POLL_MS);
    window.addEventListener(READ_EVENT, refresh);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener(READ_EVENT, refresh);
    };
  }, []);
  return (
    <Link
      href={href}
      className="nm-btn nm-btn--ghost nm-btn--icon nm-btn--sm app-settings-link sup-nav"
      aria-label={label}
      title={t('Дэмжлэг')}
      aria-current={page === '/support' ? 'page' : undefined}
    >
      <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
        <circle cx="10" cy="10" r="7.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path
          d="M7.9 7.9a2.15 2.15 0 1 1 3 2c-.6.28-.9.7-.9 1.35v.25"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <circle cx="10" cy="14" r="0.95" fill="currentColor" />
      </svg>
      {count > 0 && (
        <span className="nm-navcount" aria-hidden="true">
          {count > 9 ? '9+' : count}
        </span>
      )}
    </Link>
  );
}
