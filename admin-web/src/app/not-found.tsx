import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Хуудас олдсонгүй' };

// Next-ийн бэлэн 404 нь англи, inline `<style>`-тай (CSP хаадаг).
export default function NotFound() {
  return (
    <main className="nm-empty">
      <strong>Хуудас олдсонгүй</strong>
      <p>Хаяг буруу, эсвэл хуудсыг устгасан байна.</p>
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a className="nm-btn nm-btn--primary" href="/">
        Эхлэл рүү буцах
      </a>
    </main>
  );
}
