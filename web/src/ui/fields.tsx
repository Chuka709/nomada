// Маягтын нийтлэг талбар: шошго, алдаа, тайлбар.
import { t } from '@/i18n/t';
import { type ReactNode, useId } from 'react';

export function Field({
  label,
  hint,
  error,
  optional,
  wide,
  children,
}: {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
  optional?: boolean;
  wide?: boolean;
  children: (id: string, invalid: boolean) => ReactNode;
}) {
  const id = useId();
  return (
    <div className={wide ? 'nm-field is-wide' : 'nm-field'}>
      <label className="nm-field__label" htmlFor={id}>
        {label}
        {optional ? <span className="nm-opt"> {t('· заавал биш')}</span> : null}
      </label>
      {children(id, Boolean(error))}
      {error ? (
        <span className="nm-field__error">{error}</span>
      ) : hint ? (
        <span className="nm-field__hint">{hint}</span>
      ) : null}
    </div>
  );
}
