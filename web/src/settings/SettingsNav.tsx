// Тохиргооны зүүн цэс (дизайн систем: ScreenSettings). Зөвхөн бэлэн хуудас — хэсэг нэмэгдэх бүрт энд нэмнэ.
import Link from 'next/link';

export const SETTINGS_NAV = [
  {
    group: 'Байгууллага',
    items: [
      { href: '/settings/users', label: 'Хэрэглэгч' },
      { href: '/settings/roles', label: 'Үүрэг' },
      { href: '/settings/audit', label: 'Үйлдлийн бүртгэл' },
      { href: '/settings/groups', label: 'Машины бүлэг' },
      { href: '/settings/unit-fields', label: 'Машины нэмэлт талбар' },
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
    items: [
      { href: '/settings/notifications', label: 'Миний мэдэгдэл' },
      { href: '/settings/alert-rules', label: 'Анхааруулгын дүрэм' },
    ],
  },
  {
    group: 'Гадны систем',
    items: [
      { href: '/settings/api-keys', label: 'API түлхүүр' },
      { href: '/settings/webhooks', label: 'Webhook' },
    ],
  },
] as const;

export function SettingsNav({ current }: { current: string }) {
  return (
    <nav className="settings__nav" aria-label="Тохиргоо">
      {SETTINGS_NAV.map((g) => (
        <div key={g.group} className="settings__group">
          <div className="settings__grp">{g.group}</div>
          {g.items.map((i) => (
            <Link key={i.href} href={i.href} aria-current={i.href === current ? 'page' : undefined}>
              {i.label}
            </Link>
          ))}
        </div>
      ))}
    </nav>
  );
}
