import { t } from '@/i18n/t';
export function Switch({
  on,
  label,
  disabled,
  onToggle,
}: {
  on: boolean;
  label: string;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      className="ar-switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
    >
      <span aria-hidden="true" />
      {on ? t('Асаалттай') : t('Унтраалттай')}
    </button>
  );
}
