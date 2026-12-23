'use client';
// Дээд цэс ба ажилтны эрх. Харилцагчийн вэбтэй андуурахгүйн тулд «Админ» тэмдэгтэй.
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Problem } from '@/ui/Problem';
import { useLoad } from '@/lib/use-load';
import { AccountMenu } from './AccountMenu';
import { Logo } from './Logo';
import { loadMe, NAV, ROLE_LABEL, StaffContext } from './staff';

export function Shell({
  current,
  email,
  need,
  children,
}: {
  current: string;
  email: string;
  need?: string;
  children: ReactNode;
}) {
  const { data: me, error, reload } = useLoad(loadMe);
  return (
    <div className="ad-app">
      <header className="nm-topbar ad-topbar">
        <Link href="/" className="ad-home">
          <Logo />
          <span className="ad-badge">Админ</span>
        </Link>
        <nav aria-label="Үндсэн">
          {NAV.filter((n) => me?.permissions.includes(n.need)).map((n) => (
            <Link key={n.href} href={n.href} aria-current={n.href === current ? 'page' : undefined}>
              {n.label}
            </Link>
          ))}
        </nav>
        <AccountMenu initials={email.slice(0, 2).toUpperCase()}>
          <div className="app-account__who">
            {me && <strong className="nm-strong">{me.display_name}</strong>}
            {email}
            {me && <span className="ad-role">{ROLE_LABEL[me.role] ?? me.role}</span>}
          </div>
          <form action="/auth/logout" method="post">
            <button type="submit" className="nm-btn nm-btn--ghost nm-btn--sm">
              Гарах
            </button>
          </form>
        </AccountMenu>
      </header>
      <main className="ad-main">
        {me ? (
          <StaffContext value={me}>
            {need && !me.permissions.includes(need) ? <Problem text="Энэ хуудсыг үзэх эрх танд алга" /> : children}
          </StaffContext>
        ) : error ? (
          <Problem text={error} onRetry={reload} />
        ) : (
          <p className="ad-page nm-muted" role="status">
            Ачаалж байна…
          </p>
        )}
      </main>
    </div>
  );
}
