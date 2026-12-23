'use client';
import { useState } from 'react';
import { Field } from '@/ui/fields';
import { FormDialog, ReasonField } from '@/ui/FormDialog';
import type { PriceInput } from './billing-api';
import { type Item, ITEM_LABEL, monthName, type Price } from './module-text';
import { startMonths, thisMonth } from './price-text';

type Kind = Price['basis'] | 'list';

/** Жагсаалтын ба гэрээний үнэ нэг маягттай. */
export function PriceDialog({
  item,
  current,
  first,
  contract,
  submit,
  onClose,
}: {
  item: Item;
  current: Price | null;
  /** Энэ сард үйлчлэх (энэ төрлийн) үнэ хараахан байхгүй: энэ сараас эхэлж болно. */
  first: boolean;
  /** Гэрээний үнэ: `active` бол жагсаалтын үнэ рүү буцааж болно. */
  contract?: { active: boolean };
  submit: (body: PriceInput) => Promise<void>;
  onClose: () => void;
}) {
  const [months] = useState(() => startMonths(thisMonth(), first));
  const [kind, setKind] = useState<Kind>(current?.basis ?? 'unit');
  const [amount, setAmount] = useState(current ? String(current.amount) : '');
  const [from, setFrom] = useState(months[0] ?? '');
  const [reason, setReason] = useState('');
  const kinds: [Kind, string][] = [
    ['unit', 'Машин тутам'],
    ...(item === 'unit' ? [] : ([['tenant', 'Байгууллагад тогтмол']] as [Kind, string][])),
    ...(contract?.active ? ([['list', 'Жагсаалтын үнэ рүү буцаах']] as [Kind, string][]) : []),
  ];
  return (
    <FormDialog
      title={`${contract ? 'Гэрээний үнэ' : 'Үнэ'}: ${ITEM_LABEL[item]}`}
      action="Хадгалах"
      onClose={onClose}
      submit={() =>
        submit({
          ...(kind === 'list' ? { basis: null, amount: null } : { basis: kind, amount: Number(amount) }),
          from,
          reason,
        })
      }
    >
      {kinds.length > 1 && (
        <fieldset className="ad-choice">
          <legend className="nm-field__label">Тооцох хэлбэр</legend>
          {kinds.map(([k, label]) => (
            <label key={k}>
              <input
                type="radio"
                name="kind"
                checked={kind === k}
                onChange={() => {
                  setKind(k);
                }}
              />
              <span>{label}</span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="ad-pair">
        {kind !== 'list' && (
          <Field label="Сарын үнэ, ₮" hint="НӨАТ-гүй">
            {(id) => (
              <input
                id={id}
                className="nm-input nm-num"
                type="number"
                min={0}
                max={999_999_999_999}
                step={1}
                required
                value={amount}
                onChange={(e) => {
                  setAmount(e.target.value);
                }}
              />
            )}
          </Field>
        )}
        <Field label="Хэзээнээс" hint="Сарын 1-нээс">
          {(id) => (
            <select
              id={id}
              className="nm-select"
              value={from}
              onChange={(e) => {
                setFrom(e.target.value);
              }}
            >
              {months.map((m) => (
                <option key={m} value={m}>
                  {monthName(m)}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      <ReasonField value={reason} onChange={setReason} />
    </FormDialog>
  );
}
