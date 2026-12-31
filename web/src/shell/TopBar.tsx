'use client';
// Дээд цэс (дизайн систем: ScreenMonitoring). Server Component; зөвхөн хэрэглэгчийн цэс client. Цэсэнд зөвхөн бэлэн хуудас гарна:
// хийгдээгүй хэсэг (Түүх, Тайлан, …) 404 руу хөтлөхгүйн тулд нуугдана, хуудас нэмэгдэх бүрт NAV-д нэмнэ.
import { t } from '@/i18n/t';
import dynamic from 'next/dynamic';
import { closeOnLink } from '@/ui/Sheet';
import Link from 'next/link';
import { AlertsNav } from '@/alerts/AlertsNav';
import { AnnouncementBar } from '@/announcements/AnnouncementBar';
import { ChatNav } from '@/chat/ChatNav';
import type { Module } from '@/billing/module-text';
import { SupportNav } from '@/support/SupportNav';
import { SupportViewBar } from '@/support-view/SupportViewBar';
import { AccountMenu } from './AccountMenu';
import { Logo } from './Logo';
import { LogoutForm } from './LogoutForm';
import { IfModule } from './ModuleGate';

// Тусдаа файл: хуудас бүрийн эхний JS-ийг (`pnpm size`) өсгөхгүй.
const MfaReminder = dynamic(() => import('@/sessions/MfaReminder').then((m) => m.MfaReminder), { ssr: false });

const QuickSearch = dynamic(() => import('@/search/QuickSearch'), { ssr: false });

export const NAV: readonly { href: string; label: string; module?: Module }[] = [
  { href: '/today', label: t('Өнөөдөр') },
  { href: '/map', label: t('Газрын зураг') },
  { href: '/units', label: t('Машинууд') },
  { href: '/drivers', label: t('Жолооч') },
  { href: '/orders', label: t('Захиалга'), module: 'delivery' },
  { href: '/routes', label: t('Маршрут'), module: 'delivery' },
  { href: '/geofences', label: t('Геозон'), module: 'alerts' },
  { href: '/places', label: t('Цэг') },
  { href: '/reports', label: t('Тайлан'), module: 'reports' },
];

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
    <>
      <header className="nm-topbar">
        <Logo />
        {/* Утсанд цэс доороос гарна (components.css .nm-sheet). */}
        <button type="button" className="nm-btn nm-btn--secondary nm-sheet__btn" popoverTarget="app-nav">
          {t('Цэс')}
        </button>
        <nav id="app-nav" popover="auto" className="nm-sheet" aria-label={t('Үндсэн')} onClick={closeOnLink}>
          {NAV.map((n) => {
            const link = (
              <Link key={n.href} href={n.href} aria-current={n.href === current ? 'page' : undefined}>
                {n.label}
              </Link>
            );
            return n.module ? (
              <IfModule key={n.href} module={n.module}>
                {link}
              </IfModule>
            ) : (
              link
            );
          })}
          <IfModule module="delivery">
            <ChatNav current={current === '/chat'} />
          </IfModule>
          <IfModule module="alerts">
            <AlertsNav current={current === '/alerts'} user={email} />
          </IfModule>
        </nav>
        <span className="app-search">
          <QuickSearch />
        </span>
        <SupportNav page={current} />
        <Link
          href="/settings/unit-fields"
          className="nm-btn nm-btn--ghost nm-btn--icon nm-btn--sm app-settings-link"
          aria-label={t('Тохиргоо')}
          title={t('Тохиргоо')}
          aria-current={current.startsWith('/settings') ? 'page' : undefined}
        >
          <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
            <circle cx="10" cy="10" r="2.6" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path
              d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </Link>
        <AccountMenu initials={initials(email)}>
          <div className="app-account__who">{email}</div>
          <Link href="/settings/preferences" className="nm-btn nm-btn--ghost nm-btn--sm">
            {t('Миний тохиргоо')}
          </Link>
          <LogoutForm>
            <button type="submit" className="nm-btn nm-btn--ghost nm-btn--sm">
              {t('Гарах')}
            </button>
          </LogoutForm>
        </AccountMenu>
      </header>
      <SupportViewBar email={email} />
      <AnnouncementBar />
      <MfaReminder email={email} />
    </>
  );
}
