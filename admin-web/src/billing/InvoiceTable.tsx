import Link from 'next/link';
import { InvoiceTag } from './InvoiceSheet';
import { invoiceTitle } from './invoice-text';
import { type Invoice, stateOf } from './invoices-api';
import { money } from './module-text';

export function InvoiceTable({ items, showTenant }: { items: readonly Invoice[]; showTenant: boolean }) {
  // Ноорог, алгассанд хугацаа, үлдэгдэл хараахан байхгүй.
  const issued = items.some((i) => i.status === 'issued');
  return (
    <div className="ad-table ad-table--tall">
      <table className="nm-table">
        <thead>
          <tr>
            <th>Нэхэмжлэл</th>
            {showTenant && <th>Харилцагч</th>}
            {issued && <th>Төлөх хугацаа</th>}
            <th className="is-num">Дүн</th>
            {issued && <th className="is-num">Үлдэгдэл</th>}
            {issued && <th>Төлөв</th>}
          </tr>
        </thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.id}>
              <td>
                <Link href={`/invoices/${i.id}`} className="ad-link">
                  {i.number ?? invoiceTitle(i)}
                </Link>
                {i.number && <span className="nm-muted">{invoiceTitle(i)}</span>}
                {i.corrects_number && <span className="nm-muted">{i.corrects_number}-ийн</span>}
              </td>
              {showTenant && (
                <td>
                  <Link href={`/tenants/${i.tenant_id}`} className="ad-link">
                    {i.tenant_name}
                  </Link>
                </td>
              )}
              {issued && <td className="nm-num">{i.kind === 'correction' ? '' : i.due_on}</td>}
              <td className="is-num">{money(i.total)}</td>
              {issued && (
                <td className="is-num">{i.outstanding !== null && i.outstanding > 0 ? money(i.outstanding) : ''}</td>
              )}
              {issued && (
                <td>
                  <InvoiceTag state={stateOf(i)} />
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
