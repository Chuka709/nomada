// Нэхэмжлэлийн агуулга: мөрүүд, нийт дүн, төлөх данс. Харилцагчийн ба админ вэб нэг харагдана.
import { t } from '@/i18n/t';
import { type InvoiceDoc, type InvoiceState, STATE_LABEL } from './invoice-text';
import { money } from './module-text';

export function InvoiceTag({ state }: { state: InvoiceState }) {
  return <span className={`nm-tag inv-tag--${state}`}>{STATE_LABEL[state]}</span>;
}

export function InvoiceLines({ doc }: { doc: InvoiceDoc }) {
  return (
    <div className="inv-scroll">
      <table className="nm-table inv-lines">
        <thead>
          <tr>
            <th>{t('Үйлчилгээ')}</th>
            <th className="is-num">{t('Тоо#ширхэг')}</th>
            <th className="is-num">{t('Нэгж үнэ')}</th>
            <th className="is-num">{t('Дүн#мөнгө')}</th>
          </tr>
        </thead>
        <tbody>
          {doc.lines.map((l, i) => (
            <tr key={i}>
              <td>{l.description}</td>
              <td className="is-num">{l.quantity}</td>
              <td className="is-num">{money(l.price)}</td>
              <td className="is-num">{money(l.amount)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          {doc.vat_rate > 0 && (
            <>
              <tr>
                <th colSpan={3}>{t('НӨАТ-гүй дүн')}</th>
                <td className="is-num">{money(doc.subtotal)}</td>
              </tr>
              <tr>
                <th colSpan={3}>{t('НӨАТ {0}%', doc.vat_rate)}</th>
                <td className="is-num">{money(doc.vat)}</td>
              </tr>
            </>
          )}
          <tr className="inv-total">
            <th colSpan={3}>{t('Нийт')}</th>
            <td className="is-num">{money(doc.total)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

export function PayTo({ doc }: { doc: InvoiceDoc }) {
  if (!doc.seller || !doc.number) return null;
  return (
    <dl className="nm-dl inv-pay">
      <dt>{t('Хүлээн авагч#данс')}</dt>
      <dd>{doc.seller.name}</dd>
      <dt>{t('Банк')}</dt>
      <dd>{doc.seller.bank_name}</dd>
      <dt>{t('Данс')}</dt>
      <dd className="nm-num inv-copy">{doc.seller.bank_account}</dd>
      <dt>{t('Гүйлгээний утга')}</dt>
      <dd className="inv-copy">{doc.number}</dd>
    </dl>
  );
}
