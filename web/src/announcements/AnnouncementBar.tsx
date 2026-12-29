'use client';
// Бүх хуудасны дээд талын зурвас: хүчинтэй зарлал, төлөвлөсөн ба явагдаж буй засвар.
import Link from 'next/link';
import { dateTime, userZone } from '@/ui/zone';
import { workText } from './announcement-text';
import type { Banner } from './announcements-api';
import { readNews, useNews } from './news-store';

const lead = (b: Banner): string | null => {
  if (!b.work_from || !b.until) return null;
  if (!b.ongoing) return `Засвар хийнэ, ${workText(b.work_from, b.until)}`;
  return `Засвар явагдаж байна, ${dateTime(Date.parse(b.until), userZone()).slice(5, 16)} хүртэл`;
};

export function AnnouncementBar() {
  const { banners } = useNews();
  if (banners.length === 0) return null;
  return (
    <section className="news-bar" aria-label="Зарлал">
      {banners.map((b) => (
        <div key={b.id} className={`news-bar__item${b.kind === 'maintenance' ? ' is-work' : ''}`}>
          <p>
            {b.kind === 'maintenance' && <b className="nm-num">{lead(b)}</b>}
            <span>{b.title}</span>
            <Link href="/support/news">Дэлгэрэнгүй</Link>
          </p>
          {!b.ongoing && (
            <button
              type="button"
              className="nm-btn nm-btn--ghost nm-btn--icon nm-btn--sm"
              aria-label={`Нуух: ${b.title}`}
              title="Нуух"
              onClick={() => void readNews([b.id])}
            >
              <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
                <path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            </button>
          )}
        </div>
      ))}
    </section>
  );
}
