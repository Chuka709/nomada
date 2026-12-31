// Дүрмийн «Арга хэмжээний жагсаалт»: мөр бүр нэг алхам.
import { t } from '@/i18n/t';
import { Field } from '@/ui/fields';

export function StepsField({
  value,
  error,
  onChange,
}: {
  value: string[];
  error: string | undefined;
  onChange: (lines: string[]) => void;
}) {
  return (
    <div className="ar-message">
      <Field label={t('Арга хэмжээний жагсаалт')} optional error={error}>
        {(id, invalid) => (
          <textarea
            id={id}
            className="nm-input"
            rows={3}
            placeholder={[t('Жолоочид залгах'), t('Шалтгааныг тайлбарт бичих')].join('\n')}
            value={value.join('\n')}
            aria-invalid={invalid}
            aria-describedby={`${id}-hint`}
            onChange={(e) => {
              onChange(e.target.value === '' ? [] : e.target.value.split('\n'));
            }}
          />
        )}
      </Field>
      <p className="nm-muted ar-note">
        {t('Мөр бүрд нэг алхам. Анхааруулга ирэхэд хариуцсан хүн эдгээрийг харж, хийснээ тэмдэглэнэ.')}
      </p>
    </div>
  );
}
