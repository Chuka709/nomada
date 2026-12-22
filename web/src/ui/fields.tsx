// Маягтын нийтлэг талбар: шошго, алдаа, тайлбартай `Field`; байгууллагын нэмэлт талбарын `CustomInput`.
import { type ReactNode, useId } from 'react';
import type { FieldDef } from '@/units/units-list';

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
        {optional ? <span className="nm-opt"> · заавал биш</span> : null}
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

export function CustomInput({
  def,
  value,
  error,
  onChange,
}: {
  def: FieldDef;
  value: string;
  error?: string | undefined;
  onChange: (v: string) => void;
}) {
  return (
    <Field label={def.label} optional error={error}>
      {(id, err) =>
        def.type === 'select' || def.type === 'boolean' ? (
          <select
            id={id}
            className="nm-select"
            value={value}
            aria-invalid={err}
            onChange={(e) => {
              onChange(e.target.value);
            }}
          >
            <option value="">—</option>
            {def.type === 'select' && value !== '' && !(def.options ?? []).includes(value) && (
              // Тохиргооноос хассан сонголт: харагдаж, цэвэрлэх боломжтой байна.
              <option value={value}>{value} (хасагдсан)</option>
            )}
            {def.type === 'boolean' ? (
              <>
                <option value="true">Тийм</option>
                <option value="false">Үгүй</option>
              </>
            ) : (
              (def.options ?? []).map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))
            )}
          </select>
        ) : (
          <input
            id={id}
            className={`nm-input${def.type === 'number' || def.type === 'date' ? ' nm-num' : ''}`}
            type={def.type === 'date' ? 'date' : 'text'}
            inputMode={def.type === 'number' ? 'decimal' : undefined}
            maxLength={def.type === 'text' ? 500 : undefined}
            value={value}
            aria-invalid={err}
            onChange={(e) => {
              onChange(e.target.value);
            }}
          />
        )
      }
    </Field>
  );
}
