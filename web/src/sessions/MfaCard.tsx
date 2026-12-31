'use client';
import { t } from '@/i18n/t';
import { useEffect, useState } from 'react';
import { getMyMfa, MFA_SETUP_URL, type MyMfa } from '@/users/mfa-api';

/** Өөрийн хоёр шатлалт нэвтрэлт. Уншигдахгүй бол карт гарахгүй: хуудасны үндсэн ажил төхөөрөмжийн жагсаалт. */
export function MfaCard() {
  const [mfa, setMfa] = useState<MyMfa | null>(null);
  useEffect(() => {
    let cancelled = false;
    getMyMfa().then(
      (v) => {
        if (!cancelled) setMfa(v);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, []);
  if (mfa === null) return null;
  return (
    <div className="nt-card">
      <div className="nt-row">
        <span>
          {t('Хоёр шатлалт нэвтрэлт')}
          <span className="nm-muted nt-sub">{noteOf(mfa)}</span>
        </span>
        {mfa.enabled === false && (
          // Маршрутын handler, хуудас биш: `Link` урьдчилж ачаалж болохгүй.
          <a className="nm-btn nm-btn--secondary nm-btn--sm" href={MFA_SETUP_URL}>
            {t('Асаах')}
          </a>
        )}
        {mfa.enabled && <span className="nm-tag nm-tag--moving">{t('Асаалттай')}</span>}
      </div>
    </div>
  );
}

function noteOf(m: MyMfa): string {
  if (m.enabled === null) return t('Асаалттай эсэхийг одоо мэдэх боломжгүй байна');
  if (m.enabled)
    return t('Нууц үгээс гадна утасны аппын код асууна. Утсаа солих, унтраах бол байгууллагын админд хандана уу');
  return m.required
    ? t('Байгууллагын бодлогоор заавал. Дараагийн нэвтрэлтэд асууна, одоо ч асааж болно')
    : t('Нууц үг алдагдсан ч өөр хүн нэвтрэхгүй. Утсандаа баталгаажуулах апп суулгасан байх шаардлагатай');
}
