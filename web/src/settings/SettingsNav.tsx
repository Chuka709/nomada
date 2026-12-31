'use client';
// Тохиргооны зүүн цэс (дизайн систем: ScreenSettings). Зөвхөн бэлэн хуудас — хэсэг нэмэгдэх бүрт энд нэмнэ.
import { t } from '@/i18n/t';
import Link from 'next/link';
import { useState } from 'react';
import type { Module } from '@/billing/module-text';
import { fold } from '@/search/fold';
import { IfModule } from '@/shell/ModuleGate';
import { Sheet } from '@/ui/Sheet';

interface Item {
  href: string;
  label: string;
  module?: Module;
}

export const SETTINGS_NAV: readonly { group: string; items: readonly Item[] }[] = [
  {
    group: t('Миний'),
    items: [
      { href: '/settings/preferences', label: t('Дэлгэцийн тохиргоо') },
      { href: '/settings/sessions', label: t('Нэвтэрсэн төхөөрөмж') },
      { href: '/settings/notifications', label: t('Миний мэдэгдэл'), module: 'alerts' },
    ],
  },
  {
    group: t('Хүн, эрх'),
    items: [
      { href: '/settings/users', label: t('Хэрэглэгч') },
      { href: '/settings/roles', label: t('Үүрэг') },
      { href: '/settings/audit', label: t('Үйлдлийн бүртгэл') },
      { href: '/settings/logins', label: t('Нэвтрэлтийн түүх') },
    ],
  },
  {
    group: t('Машин, бүртгэл'),
    items: [
      { href: '/settings/groups', label: t('Машины бүлэг') },
      { href: '/settings/unit-templates', label: t('Тохиргооны загвар') },
      { href: '/settings/installations', label: t('Суурилуулалт') },
      { href: '/settings/unit-fields', label: t('Машины нэмэлт талбар') },
      { href: '/settings/driver-fields', label: t('Жолоочийн нэмэлт талбар') },
      { href: '/settings/place-fields', label: t('Цэгийн нэмэлт талбар') },
    ],
  },
  {
    group: t('Анхааруулга, холболт'),
    items: [
      { href: '/settings/alert-rules', label: t('Анхааруулгын дүрэм'), module: 'alerts' },
      { href: '/settings/api-keys', label: t('API түлхүүр'), module: 'integration' },
      { href: '/settings/share-links', label: t('Хуваалцсан холбоос'), module: 'delivery' },
      { href: '/settings/webhooks', label: 'Webhook', module: 'integration' },
    ],
  },
  {
    group: t('Төлбөр, өгөгдөл'),
    items: [
      { href: '/settings/billing', label: t('Модуль, үнэ') },
      { href: '/settings/invoices', label: t('Нэхэмжлэл') },
      { href: '/settings/export', label: t('Өгөгдлөө татах') },
    ],
  },
];

export function SettingsNav({ current }: { current: string }) {
  const [q, setQ] = useState('');
  const want = fold(q);
  // Бүлгийн нэрээр хайвал бүлгээрээ гарна.
  const groups = SETTINGS_NAV.map((g) => ({
    ...g,
    items: fold(g.group).includes(want) ? g.items : g.items.filter((i) => fold(i.label).includes(want)),
  })).filter((g) => g.items.length > 0);
  const label = SETTINGS_NAV.flatMap((g) => g.items).find((i) => i.href === current)?.label;
  return (
    <Sheet label={label ?? t('Тохиргоо')}>
      <nav className="settings__nav" aria-label={t('Тохиргоо')}>
        <input
          type="search"
          className="nm-input settings__find"
          placeholder={t('Тохиргоо хайх')}
          aria-label={t('Тохиргоо хайх')}
          maxLength={100}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
          }}
        />
        {groups.length === 0 && (
          <p className="nm-muted settings__none" role="status">
            {t('Ийм тохиргоо алга.')}
          </p>
        )}
        {groups.map((g) => (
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
    </Sheet>
  );
}
