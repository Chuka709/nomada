'use client';
// Шошго бичих талбар: Enter эсвэл таслалаар нэмнэ, хэрэглэж байгааг доороос нь сонгоно.
import { t } from '@/i18n/t';
import { useState } from 'react';
import { addTags, cleanTag, hasTag, MAX_TAG_LENGTH, MAX_TAGS, type TagCount, tagKey } from './tags';

const SUGGESTIONS = 12;

export function TagInput({
  id,
  value,
  known,
  onChange,
}: {
  id: string;
  value: readonly string[];
  known: readonly TagCount[];
  onChange: (tags: string[]) => void;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const commit = (s: string): void => {
    const r = addTags(value, s, known);
    if (r.tags.length !== value.length) onChange(r.tags);
    setError(r.error ?? '');
    setText(r.error ? s : '');
  };
  const needle = tagKey(text.trim());
  const free = known.filter((k) => !hasTag(value, k.tag) && tagKey(k.tag).includes(needle));
  const shown = [...free].sort((a, b) => b.units - a.units).slice(0, SUGGESTIONS);
  return (
    <div className="nm-taginput">
      <div className="nm-taginput__box">
        {value.map((tag) => (
          <span className="nm-tag" key={tagKey(tag)}>
            {tag}
            <button
              type="button"
              aria-label={t('«{0}» шошгыг хасах', tag)}
              onClick={() => {
                onChange(value.filter((x) => x !== tag));
                setError('');
              }}
            >
              <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                <path d="m3 3 6 6m0-6L3 9" strokeLinecap="round" />
              </svg>
            </button>
          </span>
        ))}
        <input
          id={id}
          value={text}
          autoComplete="off"
          disabled={value.length >= MAX_TAGS}
          enterKeyHint="done"
          aria-invalid={error !== ''}
          aria-describedby={`${id}-h`}
          placeholder={value.length === 0 ? t('Жишээ нь: Хөргүүртэй') : ''}
          onChange={(e) => {
            const s = e.target.value;
            if (/[,;\n]/.test(s)) commit(s);
            // Хэт уртыг бичүүлэхгүй: хадгалахад чимээгүй алга болохгүй.
            else if (cleanTag(s).length > MAX_TAG_LENGTH) setError(t('{0} тэмдэгтээс ихгүй', MAX_TAG_LENGTH));
            else {
              setText(s);
              setError('');
            }
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter' && text.trim() !== '') {
              e.preventDefault();
              commit(text);
            } else if (e.key === 'Backspace' && text === '' && value.length > 0) {
              onChange(value.slice(0, -1));
            }
          }}
          onBlur={() => {
            if (text.trim() !== '') commit(text);
          }}
        />
      </div>
      <span id={`${id}-h`} className={error ? 'nm-field__error' : 'nm-field__hint'} role={error ? 'alert' : undefined}>
        {error || t('Enter эсвэл таслалаар нэмнэ. Хамгийн ихдээ {0}', MAX_TAGS)}
      </span>
      {shown.length > 0 && value.length < MAX_TAGS && (
        <div className="nm-taginput__known" role="group" aria-label={t('Хэрэглэж байгаа шошго')}>
          {shown.map((k) => (
            <button
              type="button"
              className="nm-tag"
              key={k.tag}
              // Талбарын blur бичиж дуусаагүй хэсгийг шошго болгохоос өмнө сонголтыг авна.
              onMouseDown={(e) => {
                e.preventDefault();
              }}
              onClick={() => {
                onChange([...value, k.tag]);
                setText('');
                setError('');
              }}
            >
              + {k.tag}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
