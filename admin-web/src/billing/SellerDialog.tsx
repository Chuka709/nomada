'use client';
import { useState } from 'react';
import { FormDialog, ReasonField } from '@/ui/FormDialog';
import { orNull, TextField } from '@/ui/TextField';
import { type Seller, setSeller } from './invoices-api';

const EMPTY = { name: '', register_no: '', address: '', phone: '', email: '', bank_name: '', bank_account: '' };

/** Нэхэмжлэгч (манай байгууллага). Гарсан нэхэмжлэл өөрчлөгдөхгүй. */
export function SellerDialog({
  seller,
  onClose,
  onDone,
}: {
  seller: Seller | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [s, setS] = useState({
    ...EMPTY,
    ...(seller && {
      ...seller,
      address: seller.address ?? '',
      phone: seller.phone ?? '',
      email: seller.email ?? '',
    }),
  });
  const [vat, setVat] = useState<boolean | null>(seller?.vat_payer ?? null);
  const [reason, setReason] = useState('');
  const field = (k: keyof typeof EMPTY) => ({
    value: s[k],
    onChange: (v: string) => {
      setS({ ...s, [k]: v });
    },
  });
  return (
    <FormDialog
      title="Нэхэмжлэгч"
      action="Хадгалах"
      onClose={onClose}
      check={() => (vat === null ? 'НӨАТ төлөгч эсэхийг сонгоно уу' : null)}
      submit={async () => {
        await setSeller(
          {
            name: s.name.trim(),
            register_no: s.register_no.trim(),
            address: orNull(s.address),
            phone: orNull(s.phone),
            email: orNull(s.email),
            bank_name: s.bank_name.trim(),
            bank_account: s.bank_account.trim(),
            vat_payer: vat === true,
          },
          reason,
        );
        onDone();
      }}
    >
      <p className="nm-muted">Дараа гаргах нэхэмжлэлд хэвлэгдэнэ. Аль хэдийн гарсан нь өөрчлөгдөхгүй.</p>
      <TextField label="Байгууллагын нэр" max={200} {...field('name')} />
      <TextField label="Регистр" max={50} {...field('register_no')} />
      <div className="ad-pair">
        <TextField label="Банк" max={100} {...field('bank_name')} />
        <TextField label="Дансны дугаар" max={50} {...field('bank_account')} />
      </div>
      <TextField label="Хаяг" max={500} optional {...field('address')} />
      <div className="ad-pair">
        <TextField label="Утас" max={100} optional {...field('phone')} />
        <TextField label="И-мэйл" max={254} type="email" optional {...field('email')} />
      </div>
      <fieldset className="ad-choice">
        <legend className="nm-field__label">НӨАТ</legend>
        {([true, false] as const).map((v) => (
          <label key={String(v)}>
            <input
              type="radio"
              name="vat"
              checked={vat === v}
              onChange={() => {
                setVat(v);
              }}
            />
            <span>{v ? 'Төлөгч: үнэ дээр 10% нэмнэ' : 'Төлөгч биш'}</span>
          </label>
        ))}
      </fieldset>
      <ReasonField value={reason} onChange={setReason} />
    </FormDialog>
  );
}
