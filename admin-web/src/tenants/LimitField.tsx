import { Field } from '@/ui/fields';

export function LimitField({ value, onChange, hint }: { value: string; onChange: (v: string) => void; hint?: string }) {
  return (
    <Field label="Машины лимит" hint={hint}>
      {(id) => (
        <input
          id={id}
          className="nm-input nm-num"
          type="number"
          min={0}
          max={1_000_000}
          step={1}
          required
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
          }}
        />
      )}
    </Field>
  );
}
