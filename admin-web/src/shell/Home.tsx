'use client';
import { useRouter } from 'next/navigation';
import { useContext, useEffect } from 'react';
import { NAV, StaffContext } from './staff';

/** Ажилтны эрхэд нээлттэй эхний хуудас руу. */
export function Home() {
  const router = useRouter();
  const me = useContext(StaffContext);
  const first = NAV.find((n) => me?.permissions.includes(n.need));
  useEffect(() => {
    if (first) router.replace(first.href);
  }, [first, router]);
  return first ? null : <p className="ad-page nm-muted">Таны үүрэгт нээлттэй хуудас алга.</p>;
}
