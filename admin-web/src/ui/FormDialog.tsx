'use client';
import { type ReactNode, useState } from 'react';
import { errorText } from '@/lib/api';
import { Dialog } from './dialogs';
import { Field } from './fields';

/** Маягттай цонх: илгээж байх үед товч түгжигдэнэ, алдаа нь товчны дээр гарна. */
export function FormDialog({
  title,
  action,
  tone = 'primary',
  check,
  submit,
  onClose,
  children,
}: {
  title: string;
  action: string;
  tone?: 'primary' | 'danger';
  /** Илгээхээс өмнөх шалгалт: алдааны бичвэр эсвэл null. */
  check?: () => string | null;
  submit: () => Promise<void>;
  onClose: () => void;
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog title={title} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const bad = check?.() ?? null;
          setError(bad);
          if (bad) return;
          setBusy(true);
          submit().catch((err: unknown) => {
            setError(errorText(err));
            setBusy(false);
          });
        }}
      >
        <div className="nm-dialog__body ad-form">{children}</div>
        {error && (
          <p className="ad-form__error" role="alert">
            {error}
          </p>
        )}
        <div className="nm-dialog__footer">
          <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
            Болих
          </button>
          <button type="submit" className={`nm-btn nm-btn--${tone}`} disabled={busy}>
            {busy ? 'Түр хүлээнэ үү…' : action}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** Ажилтны өөрчлөлт бүрд заавал: түүхэд үлдэнэ (ADR-0016). */
export function ReasonField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <Field label="Шалтгаан" hint="Гэрээ, хүсэлтийн дугаар, хэн хүссэн. Түүхэд үлдэнэ">
      {(id) => (
        <input
          id={id}
          className="nm-input"
          required
          minLength={3}
          maxLength={1000}
          autoComplete="off"
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
          }}
        />
      )}
    </Field>
  );
}
