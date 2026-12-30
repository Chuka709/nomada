'use client';
// Хүсэлтийн бичилцсэн түүх, хариу бичих хэсэг (харилцагчийн ба админ вэб).
import { t } from '@/i18n/t';
import { type ReactNode, useId, useRef, useState } from 'react';
import { whenText } from '@/ui/when';
import { MAX_BODY } from './ticket-text';

export interface ThreadMessage {
  id: string;
  staff: boolean;
  author: string;
  body: string;
  at: string;
  internal?: boolean;
}

export function Thread({ messages, now }: { messages: readonly ThreadMessage[]; now: Date }) {
  return (
    <ol className="nm-thread" aria-label={t('Бичилцсэн түүх')}>
      {messages.map((m) => (
        <li key={m.id} className={m.internal ? 'is-internal' : m.staff ? 'is-staff' : undefined}>
          <p className="nm-thread__who">
            <span className="nm-strong">{m.author}</span>
            {m.internal ? (
              <span className="nm-thread__note">{t('Дотоод тэмдэглэл')}</span>
            ) : (
              m.staff && <span className="nm-muted">{t('Nomada дэмжлэг')}</span>
            )}
            <time className="nm-muted nm-num" dateTime={m.at}>
              {whenText(m.at, now)}
            </time>
          </p>
          <p className="nm-thread__body">{m.body}</p>
        </li>
      ))}
    </ol>
  );
}

export interface Draft {
  /** Дахин илгээхэд давхардахгүй: амжилттай болтол нэг бичвэрт нэг ID. */
  id: string;
  body: string;
}

export function ReplyBox({
  label,
  action,
  options,
  send,
  onError,
}: {
  label: string;
  action: string;
  options?: ReactNode;
  send: (d: Draft) => Promise<void>;
  onError: (err: unknown) => string;
}) {
  const field = useId();
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draft = useRef<Draft | null>(null);

  const submit = () => {
    const text = body.trim();
    if (!text || busy) return;
    if (draft.current?.body !== text) draft.current = { id: crypto.randomUUID(), body: text };
    setBusy(true);
    setError(null);
    send(draft.current)
      .then(
        () => {
          draft.current = null;
          setBody('');
        },
        (err: unknown) => {
          setError(onError(err));
        },
      )
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <form
      className="nm-reply"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label className="nm-field__label" htmlFor={field}>
        {label}
      </label>
      <textarea
        id={field}
        className="nm-input nm-reply__text"
        rows={4}
        maxLength={MAX_BODY}
        value={body}
        readOnly={busy}
        onChange={(e) => {
          setBody(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            submit();
          }
        }}
      />
      {error && (
        <p className="nm-field__error" role="alert">
          {error}
        </p>
      )}
      <div className="nm-reply__foot">
        {options}
        <button type="submit" className="nm-btn nm-btn--primary" disabled={busy || !body.trim()}>
          {busy ? t('Илгээж байна…') : action}
        </button>
      </div>
    </form>
  );
}
