'use client';
// Бүх харилцагчийн нэхэмжлэл: эхлээд шалгаж гаргах ноорог.
import { useCallback, useState } from 'react';
import { errorText } from '@/lib/api';
import { useLoad } from '@/lib/use-load';
import { useCan } from '@/shell/staff';
import { Problem } from '@/ui/Problem';
import { InvoiceTable } from './InvoiceTable';
import { getSeller, type Invoice, listInvoices, type View, VIEWS } from './invoices-api';
import { money } from './module-text';
import { SellerDialog } from './SellerDialog';

const EMPTY: Record<View, string> = {
  draft: 'Шалгах ноорог алга',
  open: 'Төлөөгүй нэхэмжлэл алга',
  overdue: 'Хугацаа хэтэрсэн нэхэмжлэл алга',
  paid: 'Төлсөн нэхэмжлэл алга',
  skipped: 'Алгассан нэхэмжлэл алга',
  all: 'Нэхэмжлэл алга',
};

export function InvoicesView() {
  const canManage = useCan('billing.manage');
  const [view, setView] = useState<View>('draft');
  const load = useCallback(() => listInvoices(view, null, null), [view]);
  const { data, error, reload } = useLoad(load);
  const seller = useLoad(getSeller);
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const s = data?.summary;
  return (
    <div className="ad-page">
      <header className="ad-head">
        <div>
          <h1>Нэхэмжлэл</h1>
          <p className="nm-muted">Ноорог сарын эхэнд өөрөө үүснэ. Шалгаж гаргамагц харилцагчид и-мэйлээр очно.</p>
        </div>
        {canManage && seller.data?.seller && (
          <button
            type="button"
            className="nm-btn nm-btn--secondary nm-btn--sm"
            onClick={() => {
              setNotice('');
              setOpen(true);
            }}
          >
            Нэхэмжлэгч
          </button>
        )}
      </header>
      <p className="ad-notice" role="status" aria-live="polite">
        {notice}
      </p>
      {seller.data && !seller.data.seller && (
        <div className="ad-effect ad-setup">
          <p>Нэхэмжлэгчийн нэр, регистр, дансыг оруулах хүртэл нэхэмжлэл гаргах боломжгүй.</p>
          {canManage && (
            <button
              type="button"
              className="nm-btn nm-btn--primary nm-btn--sm"
              onClick={() => {
                setOpen(true);
              }}
            >
              Оруулах
            </button>
          )}
        </div>
      )}
      {s && (
        <dl className="ad-sum">
          <div>
            <dt>Ноорог ({s.drafts})</dt>
            <dd>{money(s.draft_total)}</dd>
          </div>
          <div>
            <dt>Төлөөгүй ({s.open})</dt>
            <dd>{money(s.open_total)}</dd>
          </div>
          <div>
            <dt>Хэтэрсэн ({s.overdue})</dt>
            <dd className={s.overdue > 0 ? 'ad-late' : undefined}>{money(s.overdue_total)}</dd>
          </div>
        </dl>
      )}
      <div className="ad-filter">
        <div className="nm-segmented" role="group" aria-label="Төлөв">
          {(Object.keys(VIEWS) as View[]).map((v) => (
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
      {!data && !error && (
        <p className="nm-muted" role="status">
          Ачаалж байна…
        </p>
      )}
      {data?.items.length === 0 && (
        <div className="nm-empty">
          <p>{EMPTY[view]}</p>
        </div>
      )}
      {data && data.items.length > 0 && (
        <Pages key={view} first={data.items} cursor={data.next_cursor} view={view} tenant={null} />
      )}
      {open && (
        <SellerDialog
          seller={seller.data?.seller ?? null}
          onClose={() => {
            setOpen(false);
          }}
          onDone={() => {
            setOpen(false);
            setNotice('Нэхэмжлэгчийн мэдээллийг хадгаллаа');
            seller.reload();
          }}
        />
      )}
    </div>
  );
}

/** Эхний хуудас ба «Цааш үзэх». */
export function Pages({
  first,
  cursor,
  view,
  tenant,
}: {
  first: readonly Invoice[];
  cursor: string | null;
  view: View;
  tenant: string | null;
}) {
  const [more, setMore] = useState<{ items: Invoice[]; cursor: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const next = more ? more.cursor : cursor;
  return (
    <>
      <InvoiceTable items={[...first, ...(more?.items ?? [])]} showTenant={tenant === null} />
      {error && (
        <p className="ad-late" role="alert">
          {error}
        </p>
      )}
      {next && (
        <div>
          <button
            type="button"
            className="nm-btn nm-btn--secondary nm-btn--sm"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setError('');
              listInvoices(view, tenant, next)
                .then(
                  (r) => {
                    setMore({ items: [...(more?.items ?? []), ...r.items], cursor: r.next_cursor });
                  },
                  (err: unknown) => {
                    setError(errorText(err));
                  },
                )
                .finally(() => {
                  setBusy(false);
                });
            }}
          >
            Цааш үзэх
          </button>
        </div>
      )}
    </>
  );
}
