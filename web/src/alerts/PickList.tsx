'use client';

// Хайлттай олон сонголт (машин, бүлэг, геозон). Урт жагсаалтын эхний хэсгийг зурна; сонгосон нь үргэлж дээр.
import { localeTag, t } from '@/i18n/t';
import { useId, useMemo, useState } from 'react';

export interface PickOption {
  id: string;
  name: string;
  note?: string;
  depth?: number;
}
const SHOWN = 100;
const SEARCH_FROM = 8;
const squash = (s: string): string => s.toLocaleLowerCase(localeTag()).replace(/\s+/g, '');

export function PickList({
  label,
  hint,
  options,
  value,
  max = 1000,
  empty = t('Жагсаалт хоосон'),
  onChange,
}: {
  label: string;
  hint?: string;
  /** null — ачаалж байна. */
  options: readonly PickOption[] | null;
  value: readonly string[];
  max?: number;
  empty?: string;
  onChange: (ids: string[]) => void;
}) {
  const id = useId();
  const [q, setQ] = useState('');
  // Сонгох үед мөр үсрэхгүй: нээх үеийн сонголтоор л дээр гаргана.
  const [first] = useState(() => new Set(value));
  const picked = useMemo(() => new Set(value), [value]);
  const rows = useMemo(() => {
    const needle = squash(q.trim());
    const hit = (options ?? []).filter((o) => needle === '' || squash(`${o.name}${o.note ?? ''}`).includes(needle));
    return needle === '' && !hit.some((o) => o.depth !== undefined)
      ? [...hit.filter((o) => first.has(o.id)), ...hit.filter((o) => !first.has(o.id))]
      : hit;
  }, [options, q, first]);
  const known = new Set(options?.map((o) => o.id));
  const lost = options ? value.filter((x) => !known.has(x)).length : 0;

  return (
    <div className="nm-field ar-pick" role="group" aria-labelledby={id}>
      <span className="nm-field__label" id={id}>
        {label}
        {value.length > 0 && <span className="nm-opt"> {t('· {0} сонгосон', value.length)}</span>}
      </span>
      {options === null ? (
        <span className="nm-muted">{t('Ачаалж байна…')}</span>
      ) : options.length === 0 ? (
        <span className="nm-muted">{empty}</span>
      ) : (
        <div className="ar-pick__box">
          {options.length > SEARCH_FROM && (
            <input
              type="search"
              className="nm-input"
              placeholder={t('Хайх')}
              aria-label={t('{0} хайх', label)}
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
              }}
            />
          )}
          <ul>
            {rows.slice(0, SHOWN).map((o) => (
              <li key={o.id}>
                <label style={o.depth ? { paddingInlineStart: `${String(o.depth * 20 + 12)}px` } : undefined}>
                  <input
                    type="checkbox"
                    className="nm-check"
                    checked={picked.has(o.id)}
                    disabled={!picked.has(o.id) && value.length >= max}
                    onChange={(e) => {
                      onChange(e.target.checked ? [...value, o.id] : value.filter((x) => x !== o.id));
                    }}
                  />
                  <span>{o.name}</span>
                  {o.note && <span className="nm-muted">{o.note}</span>}
                </label>
              </li>
            ))}
          </ul>
          {rows.length === 0 && <p className="nm-muted ar-pick__more">{t('Олдсонгүй')}</p>}
          {rows.length > SHOWN && (
            <p className="nm-muted ar-pick__more">{t('Дахиад {0} байна, хайж нарийсгана уу', rows.length - SHOWN)}</p>
          )}
        </div>
      )}
      {lost > 0 && <span className="nm-field__hint">{t('{0} сонголт жагсаалтад алга', lost)}</span>}
      {hint && <span className="nm-field__hint">{hint}</span>}
    </div>
  );
}
