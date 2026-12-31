'use client';
// Машины хүснэгтэд харуулах багана. Сонгомогц үйлчилнэ.
import { t } from '@/i18n/t';
import { Dialog } from '@/ui/dialogs';
import type { Column } from './unit-columns';

export default function ColumnsDialog({
  columns,
  shown,
  empty,
  onChange,
  onClose,
}: {
  columns: readonly Column[];
  shown: readonly string[];
  /** Нэг ч машинд бөглөөгүй. */
  empty: readonly string[];
  /** `null` — анхны байдал. */
  onChange: (ids: string[] | null) => void;
  onClose: () => void;
}) {
  return (
    <Dialog title={t('Харуулах багана')} onClose={onClose}>
      <div className="nm-dialog__body units-cols">
        {columns.map((c) => (
          <label key={c.id}>
            <input
              type="checkbox"
              className="nm-check"
              checked={shown.includes(c.id)}
              onChange={(e) => {
                onChange(e.target.checked ? [...shown, c.id] : shown.filter((x) => x !== c.id));
              }}
            />
            <span>{c.label}</span>
            {empty.includes(c.id) && <span className="nm-muted">{t('бөглөөгүй')}</span>}
          </label>
        ))}
      </div>
      <div className="nm-dialog__footer">
        <button
          type="button"
          className="nm-btn nm-btn--secondary"
          onClick={() => {
            onChange(null);
          }}
        >
          {t('Анхны байдал')}
        </button>
        <button type="button" className="nm-btn nm-btn--primary" onClick={onClose}>
          {t('Болсон')}
        </button>
      </div>
    </Dialog>
  );
}
