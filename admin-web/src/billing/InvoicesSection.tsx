'use client';
// Харилцагчийн хуудас: нэхэмжлэл ба төлөгчийн албан ёсны мэдээлэл.
import { useRouter } from 'next/navigation';
import { useCallback, useState } from 'react';
import { useLoad } from '@/lib/use-load';
import { useCan } from '@/shell/staff';
import { FormDialog, ReasonField } from '@/ui/FormDialog';
import { Problem } from '@/ui/Problem';
import { Section } from '@/ui/Section';
import { orNull, TextField } from '@/ui/TextField';
import { createInvoice, type Details, getDetails, listInvoices, setDetails } from './invoices-api';
import { Pages } from './InvoicesView';

export function InvoicesSection({
  tenant,
  name,
  onChanged,
}: {
  tenant: string;
  name: string;
  onChanged: (notice: string) => void;
}) {
  const can = useCan('billing.manage');
  const load = useCallback(
    async () => ({ list: await listInvoices('all', tenant, null), details: (await getDetails(tenant)).details }),
    [tenant],
  );
  const { data, error, reload } = useLoad(load);
  const [open, setOpen] = useState<'details' | 'create' | null>(null);
  const close = () => {
    setOpen(null);
  };
  return (
    <Section
      title="Нэхэмжлэл"
      action={
        can &&
        data && (
          <span className="ad-head__actions">
            <button
              type="button"
              className="nm-btn nm-btn--ghost nm-btn--sm"
              onClick={() => {
                setOpen('details');
              }}
            >
              Төлөгчийн мэдээлэл
            </button>
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm"
              onClick={() => {
                setOpen('create');
              }}
            >
              Гар нэхэмжлэл
            </button>
          </span>
        )
      }
    >
      {error && <Problem text={error} onRetry={reload} />}
      {!data && !error && (
        <p className="nm-muted" role="status">
          Ачаалж байна…
        </p>
      )}
      {data && (
        <p className={data.details?.register_no ? 'nm-muted' : 'ad-warn'}>
          {data.details
            ? `${data.details.legal_name}, регистр ${data.details.register_no ?? 'оруулаагүй'}`
            : 'Төлөгчийн албан ёсны нэр, регистрийг оруулаагүй'}
        </p>
      )}
      {data?.list.items.length === 0 && <p className="nm-muted">Нэхэмжлэл алга.</p>}
      {data && data.list.items.length > 0 && (
        <Pages first={data.list.items} cursor={data.list.next_cursor} view="all" tenant={tenant} />
      )}
      {open === 'details' && (
        <DetailsDialog
          tenant={tenant}
          name={name}
          details={data?.details ?? null}
          onClose={close}
          onDone={() => {
            close();
            reload();
            onChanged('Төлөгчийн мэдээллийг хадгаллаа');
          }}
        />
      )}
      {open === 'create' && <CreateDialog tenant={tenant} name={name} onClose={close} />}
    </Section>
  );
}

function CreateDialog({ tenant, name, onClose }: { tenant: string; name: string; onClose: () => void }) {
  const router = useRouter();
  const [reason, setReason] = useState('');
  return (
    <FormDialog
      title="Гар нэхэмжлэл"
      action="Ноорог үүсгэх"
      onClose={onClose}
      submit={async () => {
        router.push(`/invoices/${await createInvoice(tenant, null, reason)}`);
      }}
    >
      <p className="nm-strong">{name}</p>
      <p className="nm-muted">Төхөөрөмж, суурилуулалт зэрэг сарын төлбөрөөс тусдаа нэхэмжлэл. Мөрөө дараа нь нэмнэ.</p>
      <ReasonField value={reason} onChange={setReason} />
    </FormDialog>
  );
}

function DetailsDialog({
  tenant,
  name,
  details,
  onClose,
  onDone,
}: {
  tenant: string;
  name: string;
  details: Details | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [legal, setLegal] = useState(details?.legal_name ?? name);
  const [register, setRegister] = useState(details?.register_no ?? '');
  const [address, setAddress] = useState(details?.address ?? '');
  const [reason, setReason] = useState('');
  return (
    <FormDialog
      title="Төлөгчийн мэдээлэл"
      action="Хадгалах"
      onClose={onClose}
      submit={async () => {
        const body = { legal_name: legal.trim(), register_no: orNull(register), address: orNull(address) };
        await setDetails(tenant, body, reason);
        onDone();
      }}
    >
      <TextField label="Албан ёсны нэр" max={200} value={legal} onChange={setLegal} />
      <TextField label="Регистр" max={50} optional value={register} onChange={setRegister} />
      <TextField label="Хаяг" max={500} optional value={address} onChange={setAddress} />
      <ReasonField value={reason} onChange={setReason} />
    </FormDialog>
  );
}
