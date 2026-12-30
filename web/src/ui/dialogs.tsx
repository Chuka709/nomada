'use client';

// Тохиргооны хуудсуудын нийтлэг цонх: гарчигтай `Dialog`, баталгаажуулах `Confirm`.
import { t } from '@/i18n/t';
import { type ReactNode, useId, useState } from 'react';
import { useModal } from './use-modal';

export function Dialog({
  title,
  wide,
  alert,
  onClose,
  children,
}: {
  title: string;
  wide?: boolean;
  alert?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const [close] = useState(() => onClose);
  const ref = useModal(close);
  const titleId = useId();
  return (
    <dialog
      ref={ref}
      className={`nm-dialog uf-dialog${wide ? ' wh-log' : ''}`}
      role={alert ? 'alertdialog' : undefined}
      aria-labelledby={titleId}
    >
      <h2 className="nm-dialog__title wh-title" id={titleId}>
        {title}
      </h2>
      {children}
    </dialog>
  );
}

export function Confirm<T>({
  title,
  text,
  action,
  tone = 'danger',
  run,
  onDone,
  onClose,
  onError,
}: {
  title: string;
  text: string;
  action: string;
  tone?: 'danger' | 'primary';
  run: () => Promise<T>;
  onDone: (r: T) => void;
  onClose: () => void;
  onError: (err: unknown) => string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog title={title} alert onClose={onClose}>
      <div className="nm-dialog__body">
        <p className="nm-muted">{text}</p>
        {error && (
          <p className="uf-dialog__error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="nm-dialog__footer">
        <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose} autoFocus>
          {t('Болих')}
        </button>
        <button
          type="button"
          className={`nm-btn nm-btn--${tone}`}
          disabled={busy}
          onClick={() => {
            setBusy(true);
            run().then(onDone, (err: unknown) => {
              setError(onError(err));
              setBusy(false);
            });
          }}
        >
          {action}
        </button>
      </div>
    </Dialog>
  );
}
