'use client';
import { useCallback, useState } from 'react';
import { errorText } from '@/lib/api';
import { useLoad } from '@/lib/use-load';
import { Problem } from '@/ui/Problem';
import { Section } from '@/ui/Section';
import { whenText } from '@/ui/when';
import { historyText } from './tenant-text';
import { type History, tenantHistory } from './tenants-api';

/** Манай ажилтны энэ харилцагчид хийсэн өөрчлөлт. */
export function HistorySection({ tenant }: { tenant: string }) {
  const load = useCallback(() => tenantHistory(tenant, null), [tenant]);
  const { data, error, reload } = useLoad(load);
  const [older, setOlder] = useState<History | null>(null);
  const [busy, setBusy] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [now] = useState(() => new Date());
  const items = data && [...data.items, ...(older?.items ?? [])];
  const next = older ? older.next_before : (data?.next_before ?? null);

  return (
    <Section title="Манай ажилтны үйлдэл">
      {error && !data && <Problem text={error} onRetry={reload} />}
      {!data && !error && <p className="nm-muted">Ачаалж байна…</p>}
      {items?.length === 0 && <p className="nm-muted">Одоогоор өөрчлөлт хийгээгүй.</p>}
      {items && items.length > 0 && (
        <ol className="ad-history">
          {items.map((h) => {
            const { title, lines } = historyText(h);
            return (
              <li key={h.id}>
                <time className="nm-muted nm-num" dateTime={h.at}>
                  {whenText(h.at, now)}
                </time>
                <div>
                  <span className="nm-strong">{title}</span>
                  {lines.map((l) => (
                    <span key={l}>{l}</span>
                  ))}
                  <span className="nm-muted">
                    {h.staff_name}
                    {h.reason && `: ${h.reason}`}
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {moreError && (
        <p className="ad-warn" role="alert">
          {moreError}
        </p>
      )}
      {next && (
        <button
          type="button"
          className="nm-btn nm-btn--secondary nm-btn--sm"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setMoreError(null);
            tenantHistory(tenant, next)
              .then(
                (p) => {
                  setOlder((o) => ({ items: [...(o?.items ?? []), ...p.items], next_before: p.next_before }));
                },
                (err: unknown) => {
                  setMoreError(errorText(err));
                },
              )
              .finally(() => {
                setBusy(false);
              });
          }}
        >
          {busy ? 'Ачаалж байна…' : 'Өмнөхийг үзэх'}
        </button>
      )}
    </Section>
  );
}
