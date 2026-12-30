import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import Script from 'next/script';
import type { ReactNode } from 'react';
import { ClientOnly } from '@/i18n/ClientOnly';
import { requestLanguage, scriptUrl } from '@/i18n/server';
import { METRIC, parseUnits, UNITS_COOKIE, unitsCookie } from '@/ui/units';
import './globals.css';

export const metadata: Metadata = {
  title: 'Nomada',
  description: 'GPS мониторинг',
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const lang = await requestLanguage();
  // Сервер нэгжийг мэдэхгүй, км-ээр зурна: миль, галлонтой хуудсыг хэлтэй адил хөтөч л зурна (ADR-0035).
  const metric = unitsCookie(parseUnits((await cookies()).get(UNITS_COOKIE)?.value)) === unitsCookie(METRIC);
  return (
    <html lang={lang}>
      <body className="nm-root">
        {lang === 'mn' ? (
          metric ? (
            children
          ) : (
            <ClientOnly>{children}</ClientOnly>
          )
        ) : (
          <>
            <Script src={scriptUrl(lang)} strategy="beforeInteractive" />
            <ClientOnly>{children}</ClientOnly>
          </>
        )}
      </body>
    </html>
  );
}
