import type { Metadata } from 'next';
import Script from 'next/script';
import type { ReactNode } from 'react';
import { ClientOnly } from '@/i18n/ClientOnly';
import { requestLanguage, scriptUrl } from '@/i18n/server';
import './globals.css';

export const metadata: Metadata = {
  title: 'Nomada',
  description: 'GPS мониторинг',
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const lang = await requestLanguage();
  return (
    <html lang={lang}>
      <body className="nm-root">
        {lang === 'mn' ? (
          children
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
