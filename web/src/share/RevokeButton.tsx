'use client';
import { t } from '@/i18n/t';
import { useState } from 'react';
import { revokeLink, type ShareLink } from './share-api';

/** Цуцлахыг буцаадаггүй тул нэг удаа лавлана. */
export function RevokeButton({
  link,
  onDone,
  onError,
}: {
  link: ShareLink;
  onDone: () => void;
  onError: (err: unknown) => void;
}) {
  const [step, setStep] = useState<'idle' | 'ask' | 'busy'>('idle');
  if (step === 'idle')
    return (
      <button
        type="button"
        className="nm-btn nm-btn--ghost nm-btn--sm uf-table__del"
        aria-label={t('Цуцлах: {0}', link.title)}
        onClick={() => {
          setStep('ask');
        }}
      >
        {t('Цуцлах#холбоос')}
      </button>
    );
  return (
    <span className="shr-ask">
      <button
        type="button"
        className="nm-btn nm-btn--danger nm-btn--sm"
        disabled={step === 'busy'}
        autoFocus
        onClick={() => {
          setStep('busy');
          revokeLink(link.id).then(onDone, (err: unknown) => {
            setStep('idle');
            onError(err);
          });
        }}
      >
        {t('Одоо цуцлах')}
      </button>
      <button
        type="button"
        className="nm-btn nm-btn--ghost nm-btn--sm"
        disabled={step === 'busy'}
        onClick={() => {
          setStep('idle');
        }}
      >
        {t('Болих')}
      </button>
    </span>
  );
}
