// Байгууллагын нэмэлт талбарын оролт: төрлөөсөө хамаарч жагсаалт, огноо, тоо, бичвэр.
import { t } from '@/i18n/t';
import type { FieldDef } from '@/units/units-list';
import { Field } from './fields';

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
              <option value={value}>{t('{0} (хасагдсан)', value)}</option>
            )}
            {def.type === 'boolean' ? (
              <>
                <option value="true">{t('Тийм')}</option>
                <option value="false">{t('Үгүй')}</option>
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
