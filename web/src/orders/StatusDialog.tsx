'use client';
// Төлөв солих баталгаажуулалт: амжилтгүйд шалтгаан, хүргэснийг буцаахад тайлбар заавал.
import { t } from '@/i18n/t';
import { useState } from 'react';
import { Dialog } from '@/ui/dialogs';
import { Field } from '@/ui/fields';
import { type FailReason, type Order, REASON_LABEL, setOrderStatus } from './orders-api';

export type Target = 'failed' | 'cancelled' | 'new';
const TEXT: Record<Target, { title: string; action: string }> = {
  failed: { title: t('Амжилтгүй болгох'), action: t('Амжилтгүй болгох') },
  cancelled: { title: t('Захиалга цуцлах'), action: t('Захиалга цуцлах') },
  new: { title: t('Дахин нээх'), action: t('Дахин нээх') },
};

export default function StatusDialog({
  order,
  target,
  onDone,
  onClose,
  onError,
}: {
  order: Order;
  target: Target;
  onDone: (o: Order) => void;
  onClose: () => void;
  onError: (err: unknown) => string;
}) {
  const [reason, setReason] = useState<FailReason | ''>('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Сүлжээ тасарч дахин дарахад хоёр удаа хийгдэхгүй.
  const [action] = useState(() => crypto.randomUUID());
  const needNote = reason === 'other' || (target === 'new' && order.status === 'delivered');
  const ready = (target !== 'failed' || reason !== '') && (!needNote || note.trim() !== '');
  const { title, action: label } = TEXT[target];
  const danger = target === 'failed' || target === 'cancelled';
  return (
    <Dialog title={`№ ${String(order.number)} · ${title}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!ready) return;
          setBusy(true);
          setOrderStatus(order.id, {
            status: target,
            action_id: action,
            ...(target === 'failed' && reason !== '' ? { reason } : {}),
            ...(note.trim() ? { note: note.trim() } : {}),
          }).then(onDone, (err: unknown) => {
            setError(onError(err));
            setBusy(false);
          });
        }}
      >
        <div className="nm-dialog__body uf-dialog__fields">
          {target === 'failed' && (
            <Field label={t('Шалтгаан')}>
              {(id) => (
                <select
                  id={id}
                  className="nm-select"
                  autoFocus
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value as FailReason | '');
                  }}
                >
                  <option value="">{t('Сонгоно уу')}</option>
                  {Object.entries(REASON_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          )}
          <Field label={target === 'new' ? t('Яагаад буцааж байна') : t('Тэмдэглэл')} optional={!needNote}>
            {(id) => (
              <textarea
                id={id}
                className="nm-input geo__desc"
                rows={2}
                maxLength={1000}
                autoFocus={target !== 'failed'}
                value={note}
                onChange={(e) => {
                  setNote(e.target.value);
                }}
              />
            )}
          </Field>
          {error && (
            <p className="uf-dialog__error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="nm-dialog__footer">
          <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
            {t('Болих')}
          </button>
          <button
            type="submit"
            className={`nm-btn ${danger ? 'nm-btn--danger' : 'nm-btn--primary'}`}
            disabled={busy || !ready}
          >
            {label}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
