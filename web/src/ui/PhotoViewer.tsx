'use client';
/* eslint-disable @next/next/no-img-element -- зураг session cookie-той proxy-гоор ирдэг: next/image-ийн optimizer хэрэггүй */
// Зургийг томруулж үзэх цонх: өмнөх, дараах, (эрхтэй бол) устгах.
import { t } from '@/i18n/t';
import { useEffect, useId, useRef, useState } from 'react';
import { useModal } from './use-modal';

export interface ViewerPhoto {
  id: string;
  src: string;
}
export function PhotoViewer({
  photos,
  index,
  name,
  remove,
  onClose,
  onShow,
  onError = () => t('Алдаа гарлаа. Дахин оролдоно уу'),
}: {
  photos: readonly ViewerPhoto[];
  index: number;
  name: string;
  /** Өгөөгүй бол «Устгах» товчгүй. */
  remove?: (id: string) => Promise<void>;
  onClose: () => void;
  onShow: (id: string) => void;
  onError?: (err: unknown) => string;
}) {
  const ref = useModal(onClose);
  const closeButton = useRef<HTMLButtonElement>(null);
  // showModal() эхний товчийг («Устгах») фокуслодог: Enter-ээр санамсаргүй устгахаас сэргийлнэ.
  useEffect(() => {
    closeButton.current?.focus();
  }, []);
  const titleId = useId();
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const photo = photos[index];
  if (!photo) return null;
  const go = (step: number) => {
    const next = photos[index + step];
    if (!next || busy) return;
    setConfirming(null);
    setError(null);
    onShow(next.id);
  };
  const asking = confirming === photo.id;
  return (
    <dialog
      ref={ref}
      className="nm-dialog photo-view"
      aria-labelledby={titleId}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') go(-1);
        if (e.key === 'ArrowRight') go(1);
      }}
    >
      <h2 className="photo-view__title" id={titleId}>
        {name}
        <span className="nm-muted nm-num">
          {index + 1} / {photos.length}
        </span>
      </h2>
      <img key={photo.id} src={photo.src} alt={t('{0}: зураг {1}', name, String(index + 1))} />
      {error && (
        <p className="nm-field__error photo-view__error" role="alert">
          {error}
        </p>
      )}
      <div className="nm-dialog__footer photo-view__foot">
        {remove && (
          <button
            type="button"
            className={`nm-btn nm-btn--sm ${asking ? 'nm-btn--danger' : 'nm-btn--ghost geo__del'}`}
            disabled={busy}
            onClick={() => {
              if (!asking) {
                setConfirming(photo.id);
                return;
              }
              setBusy(true);
              setError(null);
              remove(photo.id)
                .catch((err: unknown) => {
                  setError(onError(err));
                })
                .finally(() => {
                  setBusy(false);
                });
            }}
          >
            {busy ? t('Устгаж байна…') : asking ? t('Тийм, устга') : t('Устгах')}
          </button>
        )}
        <span className="photo-view__gap" />
        {photos.length > 1 && (
          <>
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm"
              disabled={index === 0}
              onClick={() => {
                go(-1);
              }}
            >
              {t('Өмнөх')}
            </button>
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm"
              disabled={index === photos.length - 1}
              onClick={() => {
                go(1);
              }}
            >
              {t('Дараах')}
            </button>
          </>
        )}
        <button ref={closeButton} type="button" className="nm-btn nm-btn--primary nm-btn--sm" onClick={onClose}>
          {t('Хаах')}
        </button>
      </div>
    </dialog>
  );
}
