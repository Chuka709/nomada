'use client';
import { useState } from 'react';
import { FormDialog, ReasonField } from '@/ui/FormDialog';
import { type InvoiceDetail, setLines } from './invoices-api';
import { money } from './module-text';

interface Row {
  key: number;
  description: string;
  quantity: string;
  price: string;
}
const blank = (key: number, back: boolean): Row => ({ key, description: '', quantity: back ? '-1' : '1', price: '' });

/** Гараар нэмсэн мөрүүд: төхөөрөмж, суурилуулалт, хөнгөлөлт. Сарын үйлчилгээний мөр эндээс өөрчлөгдөхгүй. */
export function LinesDialog({
  invoice: d,
  onClose,
  onDone,
}: {
  invoice: InvoiceDetail;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const back = d.kind === 'correction';
  const [rows, setRows] = useState<Row[]>(() => {
    const old = d.lines
      .filter((l) => l.kind === 'manual')
      .map((l, key) => ({ key, description: l.description, quantity: String(l.quantity), price: String(l.price) }));
    return old.length > 0 ? old : [blank(0, back)];
  });
  const [reason, setReason] = useState('');
  const total = rows.reduce((s, r) => s + Number(r.quantity) * Number(r.price), 0);
  const edit = (key: number, patch: Partial<Row>) => {
    setRows((all) => all.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  };
  return (
    <FormDialog
      title="Гар мөр"
      action="Хадгалах"
      onClose={onClose}
      check={() => (rows.some((r) => Number(r.quantity) === 0) ? 'Тоо 0 байж болохгүй' : null)}
      submit={async () => {
        await setLines(
          d.id,
          rows.map((r) => ({
            description: r.description.trim(),
            quantity: Number(r.quantity),
            price: Number(r.price),
          })),
          reason,
        );
        onDone('Мөрүүдийг хадгаллаа');
      }}
    >
      <p className="nm-muted">
        {back
          ? 'Буцаах дүнг сөрөг тоогоор: −1 × 50,000.'
          : 'Төхөөрөмж, суурилуулалт, хөнгөлөлт. Хөнгөлөлтийг сөрөг тоогоор: −1 × 50,000.'}
      </p>
      <ul className="ad-rows">
        {rows.map((r, i) => (
          <li key={r.key}>
            <input
              className="nm-input"
              aria-label={`Мөр ${String(i + 1)}: тайлбар`}
              placeholder="Тайлбар"
              required
              maxLength={300}
              value={r.description}
              onChange={(e) => {
                edit(r.key, { description: e.target.value });
              }}
            />
            <input
              className="nm-input nm-num"
              aria-label={`Мөр ${String(i + 1)}: тоо`}
              placeholder="Тоо"
              type="number"
              step={1}
              min={-1_000_000}
              max={1_000_000}
              required
              value={r.quantity}
              onChange={(e) => {
                edit(r.key, { quantity: e.target.value });
              }}
            />
            <input
              className="nm-input nm-num"
              aria-label={`Мөр ${String(i + 1)}: нэгж үнэ, ₮`}
              placeholder="Нэгж үнэ, ₮"
              type="number"
              step={1}
              min={0}
              max={99_999_999_999}
              required
              value={r.price}
              onChange={(e) => {
                edit(r.key, { price: e.target.value });
              }}
            />
            <button
              type="button"
              className="nm-btn nm-btn--ghost nm-btn--sm"
              aria-label={`Мөр ${String(i + 1)}-ийг хасах`}
              onClick={() => {
                setRows((all) => all.filter((x) => x.key !== r.key));
              }}
            >
              Хасах
            </button>
          </li>
        ))}
      </ul>
      <div className="ad-rows__foot">
        <button
          type="button"
          className="nm-btn nm-btn--secondary nm-btn--sm"
          disabled={rows.length >= 100}
          onClick={() => {
            setRows((all) => [...all, blank(Math.max(-1, ...all.map((x) => x.key)) + 1, back)]);
          }}
        >
          Мөр нэмэх
        </button>
        <span className="nm-num">Дүн: {money(total)}</span>
      </div>
      <ReasonField value={reason} onChange={setReason} />
    </FormDialog>
  );
}
