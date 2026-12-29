'use client';
// Дээд цэсний «Дэмжлэг»: уншаагүй хариутай хүсэлтийн тоо. Хариу минутаар яарахгүй тул 2 минут тутам асууна.
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { countUnreadTickets, READ_EVENT } from './support-api';

const POLL_MS = 120_000;

export function SupportNav({ current }: { current: boolean }) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let stopped = false;
    const refresh = () => {
      if (document.visibilityState === 'hidden') return;
      countUnreadTickets().then(
        (n) => {
          if (!stopped) setCount(n);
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
      href="/support"
      className="nm-btn nm-btn--ghost nm-btn--icon nm-btn--sm app-settings-link sup-nav"
      aria-label={count > 0 ? `Дэмжлэг, ${String(count)} шинэ хариу` : 'Дэмжлэг'}
      title="Дэмжлэг"
      aria-current={current ? 'page' : undefined}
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
