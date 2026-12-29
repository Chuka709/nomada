'use client';
// Дээд талын зурвас, «Дэмжлэг»-ийн тоо нэг эх сурвалжтай. Табанд санадаг тул хуудас солиход зурвас анивчихгүй.
import { useSyncExternalStore } from 'react';
import { type Active, getActive, markAnnouncementsRead } from './announcements-api';

const POLL_MS = 120_000;
const EMPTY: Active = { unread: 0, banners: [] };

let state = EMPTY;
let version = 0;
let askedAt = 0;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

function set(next: Active): void {
  state = next;
  listeners.forEach((l) => {
    l();
  });
}

export async function refreshNews(): Promise<void> {
  askedAt = Date.now();
  version += 1;
  const asked = version;
  try {
    const next = await getActive();
    // Дундуур нь уншсан гэж тэмдэглэсэн бол хуучин хариуг хаяна.
    if (asked === version) set(next);
  } catch {
    // Туслах мэдээлэл: сүлжээ, нэвтрэлтийн алдааг хуудас өөрөө харуулна.
  }
}
const poll = (): void => {
  if (document.visibilityState !== 'hidden' && Date.now() - askedAt >= POLL_MS - 1000) void refreshNews();
};

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  if (listeners.size === 1) {
    poll();
    timer = setInterval(poll, POLL_MS);
    document.addEventListener('visibilitychange', poll);
  }
  return () => {
    listeners.delete(cb);
    if (listeners.size > 0) return;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', poll);
  };
}

export const useNews = (): Active =>
  useSyncExternalStore(
    subscribe,
    () => state,
    () => EMPTY,
  );

/** Зурвасыг шууд нууж, дараа нь серверт тэмдэглэнэ; амжилтгүй бол дараагийн асуултад буцаж гарна. */
export async function readNews(ids: string[]): Promise<void> {
  version += 1;
  set({ ...state, banners: state.banners.filter((b) => b.ongoing || !ids.includes(b.id)) });
  try {
    await markAnnouncementsRead(ids);
  } catch {
    // Доорх асуулт жинхэнэ байдлыг харуулна.
  }
  await refreshNews();
}
