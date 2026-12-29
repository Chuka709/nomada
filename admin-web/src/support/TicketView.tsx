'use client';
import Link from 'next/link';
import { useCallback, useState } from 'react';
import { errorText } from '@/lib/api';
import { useLoad } from '@/lib/use-load';
import { useCan } from '@/shell/staff';
import { Problem } from '@/ui/Problem';
import { closeTicket, getTicket, replyTicket, type TicketDetail, waited } from './tickets-api';
import { ReplyBox, Thread } from './Thread';
import { CATEGORY_LABEL } from './ticket-text';

const STATUS = { answered: 'Хариулсан', closed: 'Дууссан' } as const;

export function TicketView({ id }: { id: string }) {
  const load = useCallback(async () => ({ t: await getTicket(id), now: new Date() }), [id]);
  const { data, error, reload } = useLoad(load);
  // Бичсэний дараах төлөв хариунд нь ирдэг: дахин уншихгүй.
  const [newer, setNewer] = useState<{ t: TicketDetail; now: Date } | null>(null);
  const [internal, setInternal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const seesTenant = useCan('tenants.view');
  const shown = newer ?? data;
  if (!shown) {
    return error ? (
      <Problem text={error} onRetry={reload} />
    ) : (
      <p className="ad-page nm-muted" role="status">
        Ачаалж байна…
      </p>
    );
  }
  const { t, now } = shown;
  const show = (x: TicketDetail) => {
    setNewer({ t: x, now: new Date() });
  };
  return (
    <div className="ad-page">
      <Link href="/support" className="ad-link">
        ← Бүх хүсэлт
      </Link>
      <header className="ad-head">
        <div>
          <h1>{t.subject}</h1>
          <p className="nm-muted">
            {t.urgent && <span className="ad-warn">Яаралтай · </span>}№{t.number} · {CATEGORY_LABEL[t.category]} ·{' '}
            {t.status === 'open' ? `${waited(t.waiting_since ?? t.last_at, now)} хариу хүлээсэн` : STATUS[t.status]}
          </p>
          <p>
            {seesTenant ? (
              <Link href={`/tenants/${t.tenant_id}`} className="ad-link">
                {t.tenant_name}
              </Link>
            ) : (
              t.tenant_name
            )}
            {' · '}
            {t.user_name}
            {t.user_email && ` · ${t.user_email}`}
          </p>
        </div>
        {t.status !== 'closed' && (
          <button
            type="button"
            className="nm-btn nm-btn--secondary"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setFailed(null);
              closeTicket(t.id)
                .then(show, (err: unknown) => {
                  setFailed(errorText(err));
                })
                .finally(() => {
                  setBusy(false);
                });
            }}
          >
            Хаах
          </button>
        )}
      </header>
      {failed && (
        <p className="ad-form__error" role="alert">
          {failed}
        </p>
      )}
      <Thread messages={t.messages} now={now} />
      <ReplyBox
        label={internal ? 'Тэмдэглэл: харилцагчид харагдахгүй' : 'Харилцагчид хариулах'}
        action={internal ? 'Тэмдэглэл нэмэх' : 'Хариу илгээх'}
        options={
          <label className="ad-internal">
            <input
              type="checkbox"
              className="nm-check"
              checked={internal}
              onChange={(e) => {
                setInternal(e.target.checked);
              }}
            />
            Зөвхөн ажилтнуудад
          </label>
        }
        send={async (d) => {
          show(await replyTicket(t.id, d, internal));
        }}
        onError={errorText}
      />
    </div>
  );
}
