'use client';

// Тохиргоо → Нэхэмжлэл: төлөх дүн, данс, өмнөх нэхэмжлэл. Төлбөр хоцорч хязгаарлагдсан үед ч нээлттэй.
import { t } from '@/i18n/t';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { GeofencesError } from '@/geofences/geofence-api';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { type FileFormat, invoiceTitle, METHOD_LABEL } from './invoice-text';
import { InvoiceLines, InvoiceTag, PayTo } from './InvoiceSheet';
import {
  getInvoice,
  type InvoiceDetail,
  type InvoiceItem,
  type InvoiceList,
  listInvoices,
  saveInvoice,
} from './invoices-api';
import { money } from './module-text';

const PATH = '/settings/invoices';

export default function InvoicesSettings({ id }: { id: string | null }) {
  return id ? <Detail key={id} id={id} /> : <List />;
}

function Failure({ text, forbidden, retry }: { text: string; forbidden: boolean; retry: () => void }) {
  return (
    <div className="nm-empty" role="alert">
      <p>{forbidden ? t('Нэхэмжлэлийг байгууллагын эзэн, санхүү харна') : text}</p>
      {!forbidden && (
        <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" onClick={retry}>
          {t('Дахин оролдох')}
        </button>
      )}
    </div>
  );
}
const isForbidden = (err: unknown): boolean => err instanceof GeofencesError && err.status === 403;

function List() {
  const { block, handle } = useSettingsErrors();
  const [data, setData] = useState<InvoiceList | null>(null);
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(
    (cursor: string | null) =>
      listInvoices(cursor).then(
        (r) => {
          setData((old) => (cursor && old ? { ...r, items: [...old.items, ...r.items] } : r));
          setFailed(null);
        },
        (err: unknown) => {
          setFailed({ text: handle(err), forbidden: isForbidden(err) });
        },
      ),
    [handle],
  );
  useEffect(() => {
    void load(null);
  }, [load]);

  return (
    <section className="settings-main" aria-labelledby="in-title">
      <header className="settings-main__head">
        <div>
          <h1 id="in-title">{t('Нэхэмжлэл')}</h1>
          <p className="nm-muted">{t('Сарын эхэнд гарч, төлбөр хариуцсан хүнд и-мэйлээр очно.')}</p>
        </div>
      </header>
      {block && <TenantBlockedNotice block={block} />}
      {!block && !data && !failed && <p className="nm-muted">{t('Ачаалж байна…')}</p>}
      {!block && failed && (
        <Failure
          {...failed}
          retry={() => {
            void load(data?.next_cursor ?? null);
          }}
        />
      )}
      {!block && data?.items.length === 0 && (
        <div className="nm-empty">
          <p>{t('Нэхэмжлэл хараахан гараагүй байна')}</p>
        </div>
      )}
      {!block && data && data.items.length > 0 && (
        <>
          <dl className="bl-sum">
            <div>
              <dt>{t('Төлөх үлдэгдэл')}</dt>
              <dd>{money(data.outstanding)}</dd>
            </div>
            {data.overdue > 0 && (
              <div className="in-late">
                <dt>{t('Хугацаа хэтэрсэн#төлбөр')}</dt>
                <dd>{money(data.overdue)}</dd>
              </div>
            )}
          </dl>
          <div className="ar-scroll">
            <table className="nm-table uf-table in-table">
              <thead>
                <tr>
                  <th>{t('Нэхэмжлэл#нэг')}</th>
                  <th>{t('Төлөх хугацаа')}</th>
                  <th className="is-num">{t('Дүн#мөнгө')}</th>
                  <th className="is-num">{t('Үлдэгдэл')}</th>
                  <th>{t('Төлөв')}</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((i) => (
                  <Row key={i.id} item={i} />
                ))}
              </tbody>
            </table>
          </div>
          {data.next_cursor && !failed && (
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm in-more"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void load(data.next_cursor).finally(() => {
                  setBusy(false);
                });
              }}
            >
              {t('Өмнөх нэхэмжлэлүүд')}
            </button>
          )}
        </>
      )}
    </section>
  );
}

function Row({ item: i }: { item: InvoiceItem }) {
  return (
    <tr>
      <td>
        <Link href={`${PATH}?id=${i.id}`} className="in-link">
          {i.number}
        </Link>
        <span className="nm-muted">{invoiceTitle(i)}</span>
      </td>
      <td className="nm-num">{i.kind === 'correction' ? '' : i.due_on}</td>
      <td className="is-num">{money(i.total)}</td>
      <td className="is-num">{i.outstanding > 0 ? money(i.outstanding) : ''}</td>
      <td>
        <InvoiceTag state={i.state} />
      </td>
    </tr>
  );
}

function Detail({ id }: { id: string }) {
  const { block, handle } = useSettingsErrors();
  const [data, setData] = useState<InvoiceDetail | null>(null);
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const [saving, setSaving] = useState<FileFormat | null>(null);
  const [problem, setProblem] = useState('');
  const load = useCallback(
    () =>
      getInvoice(id).then(
        (r) => {
          setData(r);
          setFailed(null);
        },
        (err: unknown) => {
          const missing = err instanceof GeofencesError && err.status === 404;
          setFailed({ text: missing ? t('Ийм нэхэмжлэл алга') : handle(err), forbidden: isForbidden(err) });
        },
      ),
    [id, handle],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const save = (d: InvoiceDetail, format: FileFormat) => {
    setSaving(format);
    setProblem('');
    saveInvoice(d, format)
      .catch((err: unknown) => {
        setProblem(handle(err));
      })
      .finally(() => {
        setSaving(null);
      });
  };

  return (
    <section className="settings-main in-detail" aria-label={t('Нэхэмжлэл')}>
      <nav className="nm-crumbs" aria-label={t('Зам#хуудас')}>
        <Link href={PATH}>{t('Нэхэмжлэл')}</Link>
      </nav>
      {block && <TenantBlockedNotice block={block} />}
      {!block && !data && !failed && <p className="nm-muted">{t('Ачаалж байна…')}</p>}
      {!block && !data && failed && <Failure {...failed} retry={() => void load()} />}
      {!block && data && (
        <>
          <header className="settings-main__head">
            <div>
              <h1 className="in-title">
                {data.number} <InvoiceTag state={data.state} />
              </h1>
              <p className="nm-muted">{invoiceTitle(data)}</p>
            </div>
            <div className="in-files">
              {(['pdf', 'xlsx'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  className="nm-btn nm-btn--secondary"
                  disabled={saving !== null}
                  onClick={() => {
                    save(data, f);
                  }}
                >
                  {f === 'pdf' ? t('PDF татах') : t('Excel татах')}
                </button>
              ))}
            </div>
          </header>
          {problem && (
            <p className="nm-field__error" role="alert">
              {problem}
            </p>
          )}
          <dl className="bl-sum">
            {data.kind !== 'correction' && (
              <div className={data.state === 'overdue' ? 'in-late' : undefined}>
                <dt>{t('Төлөх үлдэгдэл')}</dt>
                <dd>{money(Math.max(data.outstanding, 0))}</dd>
              </div>
            )}
            {data.kind !== 'correction' && (
              <div>
                <dt>{t('Төлөх хугацаа')}</dt>
                <dd>{data.due_on}</dd>
              </div>
            )}
            <div>
              <dt>{t('Огноо')}</dt>
              <dd>{data.issued_on}</dd>
            </div>
            {data.doc.corrects && (
              <div>
                <dt>{t('Залруулсан нэхэмжлэл')}</dt>
                <dd>
                  <Link href={`${PATH}?id=${data.doc.corrects.id}`} className="in-link">
                    {data.doc.corrects.number}
                  </Link>
                </dd>
              </div>
            )}
          </dl>
          {data.outstanding > 0 && (
            <div className="in-block">
              <h2>{t('Төлбөр төлөх')}</h2>
              <PayTo doc={data.doc} />
            </div>
          )}
          <div className="in-block">
            <h2>{t('Үйлчилгээ')}</h2>
            <InvoiceLines doc={data.doc} />
          </div>
          {(data.payments.length > 0 || data.corrections.length > 0) && (
            <div className="in-block">
              <h2>{t('Төлсөн, залруулсан')}</h2>
              <ul className="in-events">
                {data.corrections.map((c) => (
                  <li key={c.id}>
                    <span>
                      {t('Залруулга')}{' '}
                      <Link href={`${PATH}?id=${c.id}`} className="in-link">
                        {c.number}
                      </Link>
                    </span>
                    <span className="nm-num">{money(c.total)}</span>
                  </li>
                ))}
                {data.payments.map((p, n) => (
                  <li key={n}>
                    <span>
                      {p.paid_on} · {METHOD_LABEL[p.method] ?? p.method}
                    </span>
                    <span className="nm-num">{money(p.amount)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {data.doc.ebarimt_id && <p className="nm-muted">{t('И-баримт: {0}', data.doc.ebarimt_id)}</p>}
        </>
      )}
    </section>
  );
}
