import { Field } from './fields';

/** Маягтын нэг мөр текст. `optional` хоосон байж болно. */
export function TextField({
  label,
  value,
  onChange,
  max,
  optional = false,
  type = 'text',
  hint,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  max: number;
  optional?: boolean;
  type?: 'text' | 'email';
  hint?: string;
}) {
  return (
    <Field label={label} optional={optional} hint={hint}>
      {(id) => (
        <input
          id={id}
          className="nm-input"
          type={type}
          required={!optional}
          maxLength={max}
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
/** Хоосон бол `null`. */
export const orNull = (s: string): string | null => s.trim() || null;
