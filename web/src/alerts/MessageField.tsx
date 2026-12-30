// «Мэдэгдлийн текст»: чөлөөт бичвэр, хувьсагчийг курсорын байрлалд оруулах товч, шууд жишээ.
import { t } from '@/i18n/t';
import { useRef } from 'react';
import { Field } from '@/ui/fields';
import { fill, MAX_MESSAGE, VARIABLES } from './message-text';

export function MessageField({
  value,
  error,
  values,
  onChange,
}: {
  value: string | null;
  error: string | undefined;
  /** Жишээнд орлуулах утга. */
  values: Parameters<typeof fill>[1];
  onChange: (v: string | null) => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const text = value ?? '';
  const change = (next: string) => {
    // Мөр шилжсэн бичвэр хуулж тавибал нэг мөр болгоно.
    const line = next.replace(/\s*[\r\n\t]+\s*/g, ' ');
    onChange(line.trim() === '' ? null : line);
  };
  const insert = (key: string) => {
    const el = input.current;
    const [from, to] = el ? [el.selectionStart, el.selectionEnd] : [text.length, text.length];
    const token = `${from > 0 && !/[\s(«]$/.test(text.slice(0, from)) ? ' ' : ''}{${key}}`;
    change(text.slice(0, from) + token + text.slice(to));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(from + token.length, from + token.length);
    });
  };
  return (
    <div className="ar-message">
      <Field label={t('Мэдэгдлийн текст')} optional error={error}>
        {(id, invalid) => (
          <textarea
            id={id}
            ref={input}
            className="nm-input"
            rows={2}
            maxLength={MAX_MESSAGE}
            placeholder={t('Хоосон бол дүрмийн нэр, машин, цагийг илгээнэ')}
            value={text}
            aria-invalid={invalid}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault();
            }}
            onChange={(e) => {
              change(e.target.value);
            }}
          />
        )}
      </Field>
      <div className="ar-vars" role="group" aria-label={t('Текстэд хувьсагч оруулах')}>
        {VARIABLES.map((v) => (
          <button
            key={v.key}
            type="button"
            className="nm-btn nm-btn--secondary nm-btn--sm"
            title={`{${v.key}}`}
            disabled={text.length + v.key.length + 3 > MAX_MESSAGE}
            onClick={() => {
              insert(v.key);
            }}
          >
            {v.label}
          </button>
        ))}
      </div>
      {value !== null && !error && (
        <p className="ar-sample">
          <span className="nm-muted">{t('Ингэж харагдана')}</span>
          <span>{fill(value, values)}</span>
        </p>
      )}
      {value?.includes('{place}') && (
        <p className="nm-muted ar-note">
          {t(
            '«Газар» нь таны геозоны нэр. Геозоны гадна бол хамгийн ойр нь, зайтайгаа. Яг координатыг мэдэгдэлд бичихгүй.',
          )}
        </p>
      )}
    </div>
  );
}
