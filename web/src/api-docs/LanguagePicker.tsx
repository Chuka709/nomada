'use client';
import { type Language, LANGUAGE_NAME, LANGUAGES, rememberLanguage } from '@/i18n/t';

/** Нэвтрээгүй хүн хэлээ эндээс солино. */
export function LanguagePicker({ current, label }: { current: Language; label: string }) {
  return (
    <select
      className="nm-select dv-lang"
      aria-label={label}
      value={current}
      onChange={(e) => {
        const want = LANGUAGES.find((l) => l === e.target.value);
        if (want) rememberLanguage(want);
      }}
    >
      {LANGUAGES.map((l) => (
        <option key={l} value={l} lang={l}>
          {LANGUAGE_NAME[l]}
        </option>
      ))}
    </select>
  );
}
