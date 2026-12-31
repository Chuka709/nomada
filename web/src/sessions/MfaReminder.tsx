'use client';
// Эзэн, админд хоёр шатлалт нэвтрэлтийг зөвлөх зурвас (ADR-0048). Заавал биш: хаавал энэ хөтчид 30 хоног гарахгүй.
import { t } from '@/i18n/t';
import { useEffect, useState } from 'react';
import { getMyMfa, MFA_SETUP_URL } from '@/users/mfa-api';
import { hideReminder, reminderDue, reminderSettled } from './mfa-reminder';

export function MfaReminder({ email }: { email: string }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!reminderDue(email)) return;
    let cancelled = false;
    getMyMfa().then(
      (m) => {
        const needed = m.enabled === false && m.recommended && !m.required;
        if (!needed && m.enabled !== null) reminderSettled(email);
        if (!cancelled) setShown(needed);
      },
      // Дэмжлэгийн харах горим, сүлжээний алдаа: сануулахгүй.
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [email]);
  if (!shown) return null;
  return (
    <section className="news-bar" aria-label={t('Хоёр шатлалт нэвтрэлт')}>
      <div className="news-bar__item">
        <p>
          <span>{t('Бүртгэлээ хамгаалахын тулд хоёр шатлалт нэвтрэлтийг асаахыг зөвлөж байна.')}</span>
          {/* Маршрутын handler, хуудас биш: `Link` урьдчилж ачаалж болохгүй. */}
          <a href={MFA_SETUP_URL}>{t('Асаах')}</a>
        </p>
        <button
          type="button"
          className="nm-btn nm-btn--ghost nm-btn--icon nm-btn--sm"
          aria-label={t('Сануулгыг хаах')}
          title={t('30 хоног сануулахгүй')}
          onClick={() => {
            hideReminder(email);
            setShown(false);
          }}
        >
          <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
            <path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </section>
  );
}
