'use client';
// Бүх харилцагчийн модулийн хүсэлт: хүлээгдэж буй нь хуучнаасаа.
import { useCallback, useState } from 'react';
import { useLoad } from '@/lib/use-load';
import { Problem } from '@/ui/Problem';
import { listRequests } from './billing-api';
import { RequestList } from './RequestList';

const VIEWS = { pending: 'Хүлээгдэж буй', decided: 'Шийдсэн' } as const;

export function RequestsView() {
  const [view, setView] = useState<keyof typeof VIEWS>('pending');
  const load = useCallback(async () => ({ view, items: await listRequests(view) }), [view]);
  const { data, error, reload } = useLoad(load);
  const [notice, setNotice] = useState('');
  const items = data?.view === view ? data.items : null;
  return (
    <div className="ad-page">
      <header className="ad-head">
        <div>
          <h1>Модулийн хүсэлт</h1>
          <p className="nm-muted">Байгууллагын эзэн илгээсэн. Баталсны дараа л өөрчлөгдөнө.</p>
        </div>
      </header>
      <p className="ad-notice" role="status" aria-live="polite">
        {notice}
      </p>
      <div className="ad-filter">
        <div className="nm-segmented" role="group" aria-label="Төлөв">
          {(Object.keys(VIEWS) as (keyof typeof VIEWS)[]).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              onClick={() => {
                setNotice('');
                setView(v);
              }}
            >
              {VIEWS[v]}
            </button>
          ))}
        </div>
      </div>
      {error && <Problem text={error} onRetry={reload} />}
      {!items && !error && (
        <p className="nm-muted" role="status">
          Ачаалж байна…
        </p>
      )}
      {items?.length === 0 && (
        <div className="nm-empty">
          <p>{view === 'pending' ? 'Хүлээгдэж буй хүсэлт алга' : 'Шийдсэн хүсэлт алга'}</p>
        </div>
      )}
      {items && items.length > 0 && (
        <section className="ad-section" aria-label={VIEWS[view]}>
          <RequestList
            requests={items}
            showTenant
            onDone={(text) => {
              setNotice(text);
              reload();
            }}
          />
        </section>
      )}
    </div>
  );
}
