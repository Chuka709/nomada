'use client';
// Төхөөрөмжийн хэсгийн дэд цэс: эрхтэй хуудсыг л харуулна.
import Link from 'next/link';
import { useContext } from 'react';
import { StaffContext } from '@/shell/staff';

const PAGES = [
  { href: '/devices', label: 'Танигдаагүй', need: 'unknown_devices.view' },
  { href: '/devices/search', label: 'Хайх', need: 'devices.search' },
  { href: '/devices/models', label: 'Загварын сан', need: 'device_models.view' },
  { href: '/devices/undecoded', label: 'Задраагүй пакет', need: 'dlq.view' },
] as const;

export function DeviceNav({ current }: { current: (typeof PAGES)[number]['href'] }) {
  const me = useContext(StaffContext);
  return (
    <nav className="ad-subnav" aria-label="Төхөөрөмж">
      {PAGES.filter((p) => me?.permissions.includes(p.need)).map((p) => (
        <Link key={p.href} href={p.href} aria-current={p.href === current ? 'page' : undefined}>
          {p.label}
        </Link>
      ))}
    </nav>
  );
}
