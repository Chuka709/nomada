import type { Metadata } from 'next';
import { connection } from 'next/server';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Nomada админ', template: '%s — Nomada админ' },
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Урьдчилан зурсан хуудсанд nonce байхгүй, скрипт нь CSP-д хаагдана (404 г.м.).
  await connection();
  return (
    <html lang="mn">
      <body className="nm-root">{children}</body>
    </html>
  );
}
