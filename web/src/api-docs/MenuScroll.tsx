'use client';
import { type ReactNode, useEffect, useRef } from 'react';

/** Урт цэсний доод хэсгийн хуудас нээхэд идэвхтэй мөр нь харагдана. Хуудас өөрөө гүйхгүй. */
export function MenuScroll({ label, children }: { label: string; children: ReactNode }) {
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const box = nav.current;
    const at = box?.querySelector('.dv-nav__wide [aria-current]');
    if (!box || !at) return;
    const below = at.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom;
    if (below > 0) box.scrollTop += below + box.clientHeight / 3;
  }, []);
  return (
    <nav ref={nav} className="dv-nav" aria-label={label}>
      {children}
    </nav>
  );
}
