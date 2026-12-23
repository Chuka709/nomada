'use client';
// Үндсэн үнийн жагсаалт. Өнгөрсөн, одоогийн сарын үнэ өөрчлөгдөхгүй: шинэ үнэ дараагийн сараас.
import { useState } from 'react';
import { useLoad } from '@/lib/use-load';
import { useCan } from '@/shell/staff';
import { Problem } from '@/ui/Problem';
import { listPrices, setPrice } from './billing-api';
import { type Item, ITEM_ABOUT, ITEM_LABEL, ITEMS, monthName, priceText } from './module-text';
import { PriceDialog } from './PriceDialog';
import { priceLine, thisMonth } from './price-text';

export function PricesView() {
  const { data, error, reload } = useLoad(listPrices);
  const canManage = useCan('billing.manage');
  const [month] = useState(() => thisMonth());
  const [open, setOpen] = useState<Item | null>(null);
  const [notice, setNotice] = useState('');
  return (
    <div className="ad-page">
      <header className="ad-head">
        <div>
          <h1>Үнэ</h1>
          <p className="nm-muted">Сарын үнэ, НӨАТ-гүй. Гэрээний үнэгүй бүх харилцагчид үйлчилнэ.</p>
        </div>
      </header>
      <p className="ad-notice" role="status" aria-live="polite">
        {notice}
      </p>
      {error && <Problem text={error} onRetry={reload} />}
      {!data && !error && (
        <p className="nm-muted" role="status">
          Ачаалж байна…
        </p>
      )}
      {data && (
        <div className="ad-table ad-table--tall">
          <table className="nm-table">
            <thead>
              <tr>
                <th>Үйлчилгээ</th>
                <th>{monthName(month)}</th>
                <th>Товлосон</th>
                <th>Өмнөх</th>
                {canManage && (
                  <th>
                    <span className="nm-sr">Үйлдэл</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {ITEMS.map((item) => {
                const p = priceLine(data, item, month);
                return (
                  <tr key={item}>
                    <td>
                      <span className="nm-strong">{ITEM_LABEL[item]}</span>
                      <span className="nm-muted">{ITEM_ABOUT[item]}</span>
                    </td>
                    <td className={p.current ? 'nm-num' : 'ad-warn'}>{priceText(p.current)}</td>
                    <td className="nm-num">
                      {p.planned.map((x) => (
                        <span key={x.from}>
                          {monthName(x.from)}: {priceText(x)}
                        </span>
                      ))}
                    </td>
                    <td className="nm-num nm-muted">{p.previous && priceText(p.previous)}</td>
                    {canManage && (
                      <td className="is-num">
                        <button
                          type="button"
                          className="nm-btn nm-btn--ghost nm-btn--sm"
                          aria-label={`Үнэ солих: ${ITEM_LABEL[item]}`}
                          onClick={() => {
                            setNotice('');
                            setOpen(item);
                          }}
                        >
                          Солих
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {open && data && (
        <PriceDialog
          item={open}
          current={priceLine(data, open, month).current}
          first={!priceLine(data, open, month).current}
          onClose={() => {
            setOpen(null);
          }}
          submit={async (body) => {
            await setPrice(open, body);
            setOpen(null);
            setNotice(`${ITEM_LABEL[open]}: шинэ үнэ ${monthName(body.from)}аас үйлчилнэ`);
            reload();
          }}
        />
      )}
    </div>
  );
}
