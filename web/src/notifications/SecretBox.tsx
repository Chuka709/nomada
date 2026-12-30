'use client';

// Нэг л удаа харагдах нууц утга: сонгох, хуулах.
import { t } from '@/i18n/t';
import { useState } from 'react';

export function SecretBox({ value }: { value: string }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <>
      <div className="wh-secret">
        <code>{value}</code>
        <button
          type="button"
          className="nm-btn nm-btn--secondary nm-btn--sm"
          onClick={() => {
            navigator.clipboard.writeText(value).then(
              () => {
                setCopied(true);
              },
              () => {
                setCopied(false);
              },
            );
          }}
        >
          {copied ? t('Хуулсан') : t('Хуулах')}
        </button>
      </div>
      {copied === false && (
        <p className="uf-dialog__error" role="alert">
          {t('Хуулж чадсангүй. Гараар сонгож хуулна уу')}
        </p>
      )}
    </>
  );
}
