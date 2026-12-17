// Дээд цэс (дизайн систем: ScreenMonitoring). Server Component; зөвхөн хэрэглэгчийн цэс client. Цэсэнд зөвхөн бэлэн хуудас гарна:
// хийгдээгүй хэсэг (Түүх, Анхааруулга, …) 404 руу хөтлөхгүйн тулд нуугдана, хуудас нэмэгдэх бүрт NAV-д нэмнэ.
import Link from 'next/link';
import { AccountMenu } from './AccountMenu';

export const NAV = [
  { href: '/map', label: 'Газрын зураг' },
  { href: '/units', label: 'Машинууд' },
] as const;

/** Имэйлээс 2 үсэг (нэр одоогоор session-д байхгүй). */
export function initials(email: string): string {
  const local = email.split('@')[0] ?? '';
  const parts = local.split(/[._-]+/).filter(Boolean);
  const s = parts.length >= 2 ? `${parts[0]?.[0] ?? ''}${parts[1]?.[0] ?? ''}` : local.slice(0, 2);
  return s.toUpperCase() || '?';
}

/** `current` — одоогийн хуудасны зам; цэсэнд байхгүй хуудсанд (жишээ нь тохиргоо) аль нь ч тодрохгүй. */
export function TopBar({ current, email }: { current: string; email: string }) {
  return (
    <header className="nm-topbar">
      <span className="nm-topbar__brand">Nomada</span>
      <nav aria-label="Үндсэн">
        {NAV.map((n) => (
          <Link key={n.href} href={n.href} aria-current={n.href === current ? 'page' : undefined}>
            {n.label}
          </Link>
        ))}
      </nav>
      <AccountMenu initials={initials(email)}>
        <div className="app-account__who">{email}</div>
        <form action="/auth/logout" method="post">
          <button type="submit" className="nm-btn nm-btn--ghost nm-btn--sm">
            Гарах
          </button>
        </form>
      </AccountMenu>
    </header>
  );
}
