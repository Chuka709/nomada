'use client';
// Утсанд товчоор доороос гардаг хуудас; өргөн дэлгэцэд агуулга нь байрандаа (`display: contents`), товч харагдахгүй.
// Хөтчийн popover: нээх, гадуур дарж хаах, Esc-д JS хэрэггүй. Дэмждэггүй хөтөчид өргөн дэлгэцийнхтэй адил.
import { type MouseEvent, type ReactNode, useId } from 'react';

/** Холбоос дармагц хаана: хуудас ачаалагдахыг хүлээхгүй, одоо байгаа хуудсаа дарсан ч хаагдана. */
export function closeOnLink(e: MouseEvent<HTMLElement>): void {
  const sheet = e.currentTarget;
  if ((e.target as Element).closest('a') && CSS.supports('selector(:popover-open)') && sheet.matches(':popover-open')) {
    sheet.hidePopover();
  }
}

export function Sheet({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <>
      <button type="button" className="nm-btn nm-btn--secondary nm-sheet__btn" popoverTarget={id}>
        {label}
      </button>
      <div id={id} popover="auto" className="nm-sheet" aria-label={label} onClick={closeOnLink}>
        {children}
      </div>
    </>
  );
}
