'use client';
// Хэрэглэгчийн цэс: <details> дээр суурилна (JS ачаалагдаагүй ч нээгдэнэ). Гадна дарах эсвэл Esc-ээр хаагдана.
import { t } from '@/i18n/t';
import { useEffect, useRef, type ReactNode } from 'react';

export function AccountMenu({ initials, children }: { initials: string; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    const close = (e: Event): void => {
      const el = ref.current;
      if (!el?.open) return;
      if (e instanceof KeyboardEvent) {
        if (e.key !== 'Escape') return;
        el.open = false;
        el.querySelector('summary')?.focus();
        return;
      }
      if (e.target instanceof Node && !el.contains(e.target)) el.open = false;
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, []);

  return (
    <details ref={ref} className="app-account">
      <summary className="nm-account" aria-label={t('Хэрэглэгчийн цэс')}>
        <span className="nm-avatar" aria-hidden="true">
          {initials}
        </span>
      </summary>
      <div className="app-account__menu">{children}</div>
    </details>
  );
}
