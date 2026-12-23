'use client';
import { useState } from 'react';
import { Field } from '@/ui/fields';
import { FormDialog, ReasonField } from '@/ui/FormDialog';
import { orNull, TextField } from '@/ui/TextField';
import { METHOD_LABEL } from './invoice-text';
import { addPayment, type InvoiceDetail, today } from './invoices-api';
import { money } from './module-text';

export function PaymentDialog({
  invoice: d,
  onClose,
  onDone,
}: {
  invoice: InvoiceDetail;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const [max] = useState(() => today());
  const [day, setDay] = useState(max);
  const [amount, setAmount] = useState(String(d.balance.outstanding));
  const [method, setMethod] = useState('bank');
  const [reference, setReference] = useState('');
  const [reason, setReason] = useState('Дансны хуулга');
  return (
    <FormDialog
      title="Төлбөр бүртгэх"
      action="Бүртгэх"
      onClose={onClose}
      submit={async () => {
        const n = Number(amount);
        await addPayment(d.id, { paid_on: day, amount: n, method, reference: orNull(reference), reason });
        const left = d.balance.outstanding - n;
        onDone(left > 0 ? `${money(n)} бүртгэлээ. ${money(left)} үлдлээ` : 'Төлбөр бүрэн төлөгдлөө');
      }}
    >
      <p className="nm-strong">
        {d.tenant_name}, {d.number}
      </p>
      <div className="ad-pair">
        <Field label="Дүн, ₮" hint={`Үлдэгдэл ${money(d.balance.outstanding)}`}>
          {(id) => (
            <input
              id={id}
              className="nm-input nm-num"
              type="number"
              min={1}
              max={d.balance.outstanding}
              step={1}
              required
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value);
              }}
            />
          )}
        </Field>
        <Field label="Төлсөн өдөр">
          {(id) => (
            <input
              id={id}
              className="nm-input"
              type="date"
              max={max}
              required
              value={day}
              onChange={(e) => {
                setDay(e.target.value);
              }}
            />
          )}
        </Field>
      </div>
      <Field label="Хэлбэр">
        {(id) => (
          <select
            id={id}
            className="nm-select"
            value={method}
            onChange={(e) => {
              setMethod(e.target.value);
            }}
          >
            {Object.entries(METHOD_LABEL).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        )}
      </Field>
      <TextField label="Гүйлгээний дугаар, утга" max={200} optional value={reference} onChange={setReference} />
      <ReasonField value={reason} onChange={setReason} />
    </FormDialog>
  );
}
