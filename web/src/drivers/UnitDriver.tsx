'use client';
// Машины самбар дахь одоогийн жолооч: нэр, залгах. Харах эрхгүй эсвэл ачаалагдаагүй бол мөр гарахгүй.
import { t } from '@/i18n/t';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { phoneNumbers } from '@/places/places-api';
import { Avatar } from './Avatar';
import { type Assignment, listAssignments, loadDriverAccess } from './drivers-api';

const EVERY_MS = 60_000;

export function UnitDriver({ unitId }: { unitId: string }) {
  const [current, setCurrent] = useState<Assignment | null>(null);
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    const load = () => {
      listAssignments({ unit: unitId, current: true, limit: 1 }).then(
        (p) => {
          if (!cancelled) setCurrent(p.data[0] ?? null);
        },
        (err: unknown) => {
          console.warn('Жолооч ачаалагдсангүй:', err);
        },
      );
    };
    loadDriverAccess().then(
      (a) => {
        if (cancelled || !a.view) return;
        load();
        timer = setInterval(() => {
          if (!document.hidden) load();
        }, EVERY_MS);
      },
      (err: unknown) => {
        console.warn('Жолоочийн эрх шалгаж чадсангүй:', err);
      },
    );
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [unitId]);
  if (current?.unit.id !== unitId) return null;
  const { driver } = current;
  return (
    <div className="drv-row">
      <Avatar driver={driver} />
      <div>
        <Link href={`/drivers?driver=${driver.id}`}>{driver.name}</Link>
        <small className="nm-muted">{t('Жолооч#нэг')}</small>
      </div>
      {driver.phone &&
        phoneNumbers(driver.phone)
          .slice(0, 1)
          .map((p) => (
            <a key={p.href} className="nm-btn nm-btn--secondary nm-btn--sm nm-num" href={p.href}>
              {p.label}
            </a>
          ))}
    </div>
  );
}
