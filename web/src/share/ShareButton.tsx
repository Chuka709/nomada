'use client';
import { t } from '@/i18n/t';
import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import { useModules } from '@/shell/modules-store';
import { canShare, type Target } from './share-api';

const ShareDialog = dynamic(() => import('./ShareDialog'), { ssr: false });

/** «Хуваалцах» товч: эрхгүй эсвэл «Хүргэлт» модульгүй бол харагдахгүй. */
export function ShareButton({ target, title, small }: { target: Target; title: string; small?: boolean }) {
  const modules = useModules();
  const [allowed, setAllowed] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let gone = false;
    void canShare().then((ok) => {
      if (!gone) setAllowed(ok);
    });
    return () => {
      gone = true;
    };
  }, []);
  if (!allowed || !modules?.includes('delivery')) return null;
  return (
    <>
      <button
        type="button"
        className={`nm-btn nm-btn--secondary${small ? ' nm-btn--sm' : ''}`}
        onClick={() => {
          setOpen(true);
        }}
      >
        {t('Хуваалцах')}
      </button>
      {open && (
        <ShareDialog
          target={target}
          title={title}
          onClose={() => {
            setOpen(false);
          }}
        />
      )}
    </>
  );
}
