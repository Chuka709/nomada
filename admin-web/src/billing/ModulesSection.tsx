'use client';
// Харилцагчийн машин, модулийн үнэ ба төлөв, хүлээгдэж буй хүсэлт.
import { useCallback, useState } from 'react';
import { useLoad } from '@/lib/use-load';
import { useCan } from '@/shell/staff';
import { FormDialog, ReasonField } from '@/ui/FormDialog';
import { Problem } from '@/ui/Problem';
import { Section } from '@/ui/Section';
import { listRequests, setModule, setTenantPrice, type TenantItem, tenantItems } from './billing-api';
import { ITEM_LABEL, lastDay, money, monthly, monthName, priceText } from './module-text';
import { PriceDialog } from './PriceDialog';
import { RequestList } from './RequestList';

export function ModulesSection({ tenant, onChanged }: { tenant: string; onChanged: (notice: string) => void }) {
  const load = useCallback(
    async () => ({ items: await tenantItems(tenant), requests: await listRequests('pending', tenant) }),
    [tenant],
  );
  const { data, error, reload } = useLoad(load);
  const canManage = useCan('billing.manage');
  const [open, setOpen] = useState<{ what: 'price' | 'switch'; row: TenantItem } | null>(null);
  const done = (text: string) => {
    setOpen(null);
    reload();
    onChanged(text);
  };
  const close = () => {
    setOpen(null);
  };
  const cost = (r: TenantItem): number | null => (r.quantity === 0 ? 0 : r.price ? r.quantity * r.price.amount : null);
  const costs = data?.items.map(cost) ?? [];
  const total = costs.includes(null) ? null : costs.reduce<number>((a, b) => a + (b ?? 0), 0);
  const waiting = new Set<string>(data?.requests.map((r) => r.module));

  return (
    <Section title="Үйлчилгээ, үнэ">
      {error && !data && <Problem text={error} onRetry={reload} />}
      {!data && !error && <p className="nm-muted">Ачаалж байна…</p>}
      {data && data.requests.length > 0 && <RequestList requests={data.requests} showTenant={false} onDone={done} />}
      {data && (
        <div className="ad-table ad-table--tall">
          <table className="nm-table">
            <thead>
              <tr>
                <th>Үйлчилгээ</th>
                <th>Төлөв</th>
                <th>Сарын үнэ</th>
                <th className="is-num">Энэ сард</th>
                {canManage && (
                  <th>
                    <span className="nm-sr">Үйлдэл</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {data.items.map((r) => {
                const sum = cost(r);
                const running = r.enabled && !r.ends_on;
                return (
                  <tr key={r.item}>
                    <td className="nm-strong">{ITEM_LABEL[r.item]}</td>
                    <td>
                      {r.item === 'unit' ? (
                        <span className="nm-muted">Үндсэн</span>
                      ) : r.enabled && r.ends_on ? (
                        <span className="ad-warn">{lastDay(r.ends_on)} хүртэл</span>
                      ) : (
                        <span className={r.enabled ? 'nm-tag ad-tag--active' : 'nm-tag'}>
                          {r.enabled ? 'Асаалттай' : 'Унтарсан'}
                        </span>
                      )}
                    </td>
                    <td className="nm-num">
                      <span className={r.price ? undefined : 'ad-warn'}>{priceText(r.price)}</span>
                      {r.price?.contract && <span className="nm-muted">Гэрээний үнэ</span>}
                      {r.next_price && (
                        <span className="nm-muted">
                          {monthName(r.next_price.from)}аас {priceText(r.next_price)}
                        </span>
                      )}
                    </td>
                    <td className="is-num">
                      <span className={sum ? undefined : 'nm-muted'}>{sum === null ? 'Үнэгүй' : money(sum)}</span>
                      {r.price?.basis === 'unit' && r.quantity > 0 && (
                        <span className="nm-muted">{r.quantity} машин</span>
                      )}
                    </td>
                    {canManage && (
                      <td className="is-num">
                        <button
                          type="button"
                          className="nm-btn nm-btn--ghost nm-btn--sm"
                          aria-label={`Гэрээний үнэ: ${ITEM_LABEL[r.item]}`}
                          onClick={() => {
                            setOpen({ what: 'price', row: r });
                          }}
                        >
                          Гэрээний үнэ
                        </button>
                        {r.item !== 'unit' && !waiting.has(r.item) && (
                          <button
                            type="button"
                            className="nm-btn nm-btn--ghost nm-btn--sm"
                            aria-label={`${running ? 'Цуцлах' : 'Асаах'}: ${ITEM_LABEL[r.item]}`}
                            onClick={() => {
                              setOpen({ what: 'switch', row: r });
                            }}
                          >
                            {running ? 'Цуцлах' : 'Асаах'}
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th colSpan={3}>Энэ сарын дүн, НӨАТ-гүй</th>
                <td className="is-num nm-strong">{total === null ? 'Үнэ дутуу' : money(total)}</td>
                {canManage && <td />}
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      {open?.what === 'price' && (
        <PriceDialog
          item={open.row.item}
          current={open.row.price}
          first={!open.row.price?.contract}
          contract={{ active: open.row.price?.contract ?? false }}
          onClose={close}
          submit={async (body) => {
            await setTenantPrice(tenant, open.row.item, body);
            done(`${ITEM_LABEL[open.row.item]}: үнэ ${monthName(body.from)}аас үйлчилнэ`);
          }}
        />
      )}
      {open?.what === 'switch' && (
        <SwitchDialog
          tenant={tenant}
          row={open.row}
          units={data?.items.find((i) => i.item === 'unit')?.quantity ?? 0}
          onClose={close}
          onDone={done}
        />
      )}
    </Section>
  );
}

function SwitchDialog({
  tenant,
  row,
  units,
  onClose,
  onDone,
}: {
  tenant: string;
  row: TenantItem;
  units: number;
  onClose: () => void;
  onDone: (notice: string) => void;
}) {
  const [reason, setReason] = useState('');
  const on = !row.enabled || row.ends_on !== null;
  const mod = row.item;
  if (mod === 'unit') return null;
  return (
    <FormDialog
      title={`${ITEM_LABEL[mod]}: ${on ? 'асаах' : 'цуцлах'}`}
      action={on ? 'Асаах' : 'Цуцлах'}
      tone={on ? 'primary' : 'danger'}
      onClose={onClose}
      submit={async () => {
        await setModule(tenant, mod, on, reason);
        onDone(`${ITEM_LABEL[mod]}: ${on ? 'асаалаа' : 'цуцаллаа'}`);
      }}
    >
      <p className="nm-muted">
        {!on
          ? 'Энэ сарын эцэс хүртэл ажиллаж, дараа сараас төлбөр бодогдохгүй. Өгөгдөл устахгүй.'
          : row.ends_on && row.enabled
            ? 'Цуцлалтыг буцаана. Дараа сараас төлбөр үргэлжилнэ.'
            : `Шууд асна. Энэ сарын төлбөр бүтнээр: ${row.price ? money(monthly(row.price, units)) : 'үнэ тогтоогоогүй'}.`}
      </p>
      <ReasonField value={reason} onChange={setReason} />
    </FormDialog>
  );
}
