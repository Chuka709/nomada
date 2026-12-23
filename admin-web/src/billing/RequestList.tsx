'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useCan } from '@/shell/staff';
import { Field } from '@/ui/fields';
import { FormDialog } from '@/ui/FormDialog';
import { whenText } from '@/ui/when';
import { decideRequest, type ModuleRequest } from './billing-api';
import { ITEM_LABEL, money, monthly, priceText } from './module-text';

const ACTION = { enable: 'Асаах', cancel: 'Цуцлах' } as const;
const STATUS = {
  pending: 'Хүлээгдэж байна',
  approved: 'Баталсан',
  rejected: 'Татгалзсан',
  withdrawn: 'Буцаасан',
} as const;

/** Харилцагч зөвшөөрснөөс одоогийн үнэ өндөр эсвэл өөр хэлбэртэй: батлах боломжгүй, харилцагч дахин илгээнэ. */
const priceMoved = (r: ModuleRequest): boolean =>
  r.action === 'enable' &&
  r.price !== null &&
  (r.current_price?.basis !== r.price.basis || r.current_price.amount > r.price.amount);

export function RequestList({
  requests,
  showTenant,
  onDone,
}: {
  requests: readonly ModuleRequest[];
  showTenant: boolean;
  onDone: (notice: string) => void;
}) {
  const canDecide = useCan('billing.manage');
  const [open, setOpen] = useState<{ r: ModuleRequest; approve: boolean } | null>(null);
  const [now] = useState(() => new Date());
  return (
    <>
      <ul className="ad-requests">
        {requests.map((r) => (
          <li key={r.id}>
            <div>
              <p>
                <span className="nm-strong">
                  {ITEM_LABEL[r.module]}: {ACTION[r.action].toLowerCase()}
                </span>
                {showTenant && (
                  <>
                    {' · '}
                    <Link href={`/tenants/${r.tenant_id}`} className="ad-link">
                      {r.tenant_name}
                    </Link>
                  </>
                )}
              </p>
              {r.price && (
                <p className="nm-num">
                  {priceText(r.price)}
                  {r.price.basis === 'unit' && ` × ${String(r.units)} = ${money(monthly(r.price, r.units))}`}
                </p>
              )}
              {r.status === 'pending' && priceMoved(r) && (
                <p className="ad-warn">Одоогийн үнэ {priceText(r.current_price)}. Харилцагч дахин илгээх хэрэгтэй</p>
              )}
              {r.note && <p>«{r.note}»</p>}
              <p className="nm-muted">
                {r.requested_by && `${r.requested_by}, `}
                {whenText(r.requested_at, now)}
                {r.status !== 'pending' && ` · ${STATUS[r.status]}`}
                {r.status !== 'pending' && r.decided_at && ` ${whenText(r.decided_at, now)}`}
                {r.decision_note && `: ${r.decision_note}`}
              </p>
            </div>
            {canDecide && r.status === 'pending' && (
              <div className="ad-head__actions">
                {([false, true] as const).map((approve) => (
                  <button
                    key={String(approve)}
                    type="button"
                    className={`nm-btn nm-btn--sm nm-btn--${approve ? 'primary' : 'secondary'}`}
                    disabled={approve && priceMoved(r)}
                    onClick={() => {
                      setOpen({ r, approve });
                    }}
                  >
                    {approve ? 'Батлах' : 'Татгалзах'}
                  </button>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
      {open && (
        <DecideDialog
          {...open}
          onClose={() => {
            setOpen(null);
          }}
          onDone={(text) => {
            setOpen(null);
            onDone(text);
          }}
        />
      )}
    </>
  );
}

function DecideDialog({
  r,
  approve,
  onClose,
  onDone,
}: {
  r: ModuleRequest;
  approve: boolean;
  onClose: () => void;
  onDone: (notice: string) => void;
}) {
  const [reason, setReason] = useState('');
  const name = `${r.tenant_name}, ${ITEM_LABEL[r.module]}`;
  return (
    <FormDialog
      title={approve ? 'Хүсэлт батлах' : 'Хүсэлтээс татгалзах'}
      action={approve ? 'Батлах' : 'Татгалзах'}
      tone={approve ? 'primary' : 'danger'}
      onClose={onClose}
      submit={async () => {
        await decideRequest(r.id, approve, reason);
        onDone(`${name}: ${approve ? 'баталлаа' : 'татгалзлаа'}`);
      }}
    >
      <p className="nm-strong">{name}</p>
      {approve && (
        <p className="nm-muted">
          {r.action === 'enable'
            ? 'Модуль шууд асна. Энэ сарын төлбөр бүтнээр бодогдоно.'
            : 'Модуль хүсэлт илгээсэн сарын эцэс хүртэл ажиллана. Өгөгдөл устахгүй.'}
        </p>
      )}
      <Field
        label={approve ? 'Тэмдэглэл' : 'Татгалзсан шалтгаан'}
        hint={approve ? 'Зөвхөн манай түүхэд үлдэнэ' : 'Харилцагчид харагдана'}
      >
        {(id) => (
          <input
            id={id}
            className="nm-input"
            required
            minLength={3}
            maxLength={1000}
            autoComplete="off"
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
            }}
          />
        )}
      </Field>
    </FormDialog>
  );
}
