// Тохиргооны зүүн цэс (дизайн систем: ScreenSettings). Зөвхөн бэлэн хуудас — хэсэг нэмэгдэх бүрт энд нэмнэ.
import Link from 'next/link';
import type { Module } from '@/billing/module-text';
import { IfModule } from '@/shell/ModuleGate';

interface Item {
  href: string;
  label: string;
  module?: Module;
}

export const SETTINGS_NAV: readonly { group: string; items: readonly Item[] }[] = [
  {
    group: 'Миний',
    items: [
      { href: '/settings/preferences', label: 'Цагийн бүс' },
      { href: '/settings/sessions', label: 'Нэвтэрсэн төхөөрөмж' },
      { href: '/settings/notifications', label: 'Миний мэдэгдэл', module: 'alerts' },
    ],
  },
  {
    group: 'Байгууллага',
    items: [
      { href: '/settings/users', label: 'Хэрэглэгч' },
      { href: '/settings/roles', label: 'Үүрэг' },
      { href: '/settings/billing', label: 'Модуль, үнэ' },
      { href: '/settings/invoices', label: 'Нэхэмжлэл' },
      { href: '/settings/audit', label: 'Үйлдлийн бүртгэл' },
      { href: '/settings/logins', label: 'Нэвтрэлтийн түүх' },
      { href: '/settings/export', label: 'Өгөгдлөө татах' },
      { href: '/settings/groups', label: 'Машины бүлэг' },
      { href: '/settings/unit-fields', label: 'Машины нэмэлт талбар' },
      { href: '/settings/unit-templates', label: 'Тохиргооны загвар' },
      { href: '/settings/driver-fields', label: 'Жолоочийн нэмэлт талбар' },
      { href: '/settings/place-fields', label: 'Цэгийн нэмэлт талбар' },
    ],
  },
  {
    group: 'Төхөөрөмж',
    items: [{ href: '/settings/installations', label: 'Суурилуулалт' }],
  },
  {
    group: 'Мэдэгдэл',
    items: [{ href: '/settings/alert-rules', label: 'Анхааруулгын дүрэм', module: 'alerts' }],
  },
  {
    group: 'Гадны систем',
    items: [
      { href: '/settings/api-keys', label: 'API түлхүүр', module: 'integration' },
      { href: '/settings/webhooks', label: 'Webhook', module: 'integration' },
    ],
  },
];

export function SettingsNav({ current }: { current: string }) {
  return (
    <nav className="settings__nav" aria-label="Тохиргоо">
      {SETTINGS_NAV.map((g) => (
        <div key={g.group} className="settings__group">
          <div className="settings__grp">{g.group}</div>
          {g.items.map((i) => {
            const link = (
              <Link key={i.href} href={i.href} aria-current={i.href === current ? 'page' : undefined}>
                {i.label}
              </Link>
            );
            return i.module ? (
              <IfModule key={i.href} module={i.module}>
                {link}
              </IfModule>
            ) : (
              link
            );
          })}
        </div>
      ))}
    </nav>
  );
}
