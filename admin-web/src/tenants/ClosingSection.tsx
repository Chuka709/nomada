'use client';
// Гэрээ зогссон байгууллага: устгах өдөр, баталгаа, явц, устгасны акт.
import { Fragment, useEffect, useState } from 'react';
import { useCan } from '@/shell/staff';
import { Field } from '@/ui/fields';
import { FormDialog, ReasonField } from '@/ui/FormDialog';
import { Section } from '@/ui/Section';
import { dayText, mailLines, purgedLines, stepText } from './tenant-text';
import { type Closing, purgeTenant } from './tenants-api';

const POLL_MS = 5_000;

export function ClosingSection({
  closing: c,
  reload,
  onConfirmed,
}: {
  closing: Closing;
  reload: () => void;
  onConfirmed: (notice: string) => void;
}) {
  const canPurge = useCan('tenants.purge');
  const [open, setOpen] = useState(false);
  const busy = c.state === 'confirmed' || c.state === 'running';
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(reload, POLL_MS);
    return () => {
      clearInterval(t);
    };
  }, [busy, reload]);

  return (
    <Section
      title={c.state === 'done' ? 'Өгөгдлийг устгасан' : 'Өгөгдөл устгах'}
      action={
        c.ready &&
        canPurge && (
          <button
            type="button"
            className="nm-btn nm-btn--danger nm-btn--sm"
            disabled={c.draft_invoices > 0}
            onClick={() => {
              setOpen(true);
            }}
          >
            Бүрмөсөн устгах
          </button>
        )
      }
    >
      {c.state === 'waiting' && (
        <p>
          {c.ready
            ? 'Хугацаа болсон. Ерөнхий админ баталсны дараа бүх өгөгдөл устна, өөрөө устахгүй.'
            : `${dayText(c.purge_after)} хүртэл хадгална. Түүнээс өмнө төлөвийг буцааж солиход бүх түүх сэргэнэ.`}
        </p>
      )}
      {c.ready && c.draft_invoices > 0 && (
        <p className="ad-warn">Ноорог нэхэмжлэл байна. Эхлээд гаргах, эсвэл алгасах хэрэгтэй.</p>
      )}
      {busy && (
        <p role="status">
          {c.error
            ? `Түр зогссон алхам: ${stepText(c.error)}. Автоматаар дахин оролдоно.`
            : c.state === 'confirmed'
              ? 'Баталсан. Устгал удахгүй эхэлнэ.'
              : 'Устгаж байна. Том байгууллагад хэдэн цаг үргэлжилж болно.'}
        </p>
      )}
      <dl className="nm-dl">
        <dt>Гэрээ зогссон</dt>
        <dd>{dayText(c.closed_at)}</dd>
        {c.state === 'waiting' && (
          <>
            <dt>Устгах өдөр</dt>
            <dd>{dayText(c.purge_after)}</dd>
            <dt>Эзний татах багц</dt>
            <dd>{c.exported_at ? `${dayText(c.exported_at)}-нд бэлдсэн` : 'бэлдүүлээгүй'}</dd>
          </>
        )}
        {c.confirmed_by && c.confirmed_at && (
          <>
            <dt>Баталсан</dt>
            <dd>
              {c.confirmed_by}, {dayText(c.confirmed_at)}
            </dd>
          </>
        )}
        {c.finished_at && (
          <>
            <dt>Дууссан</dt>
            <dd>{dayText(c.finished_at)}</dd>
          </>
        )}
        {mailLines(c).map(([label, text]) => (
          <Fragment key={label}>
            <dt>{label}</dt>
            <dd>{text}</dd>
          </Fragment>
        ))}
      </dl>
      {c.state === 'done' && (
        <>
          <table className="nm-table ad-months">
            <thead>
              <tr>
                <th>Устгасан</th>
                <th className="is-num">Тоо</th>
              </tr>
            </thead>
            <tbody>
              {purgedLines(c.counts).map(([label, n]) => (
                <tr key={label}>
                  <td>{label}</td>
                  <td className="is-num">{n.toLocaleString('mn-MN')}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="nm-muted">
            Ажиллаж байгаа системээс устсан. Шифрлэсэн нөөцөөс 12 сарын дотор арилна. Байгууллагын нэр, нэхэмжлэл,
            төлбөр 10 жил, манай ажилтны үйлдлийн түүх хэвээр үлдэнэ.
          </p>
        </>
      )}
      {open && (
        <PurgeDialog
          closing={c}
          onClose={() => {
            setOpen(false);
          }}
          onDone={() => {
            setOpen(false);
            onConfirmed('Устгахыг баталлаа');
          }}
        />
      )}
    </Section>
  );
}

function PurgeDialog({ closing: c, onClose, onDone }: { closing: Closing; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState('');
  const [reason, setReason] = useState('');
  return (
    <FormDialog
      title="Бүх өгөгдлийг бүрмөсөн устгах"
      action="Бүрмөсөн устгах"
      tone="danger"
      onClose={onClose}
      check={() => (name.trim() === c.tenant_name.trim() ? null : 'Байгууллагын нэр таарахгүй байна')}
      submit={async () => {
        await purgeTenant(c.tenant_id, { name: name.trim(), reason });
        onDone();
      }}
    >
      <p>
        Машин, жолооч, хэрэглэгч, захиалга, зураг, байршлын бүх түүх устна. Баталсны дараа зогсоох, сэргээх боломжгүй.
        Нэхэмжлэл, төлбөр үлдэнэ.
      </p>
      {!c.exported_at && <p className="ad-warn">Эзэн өгөгдлөө нэг ч удаа бэлдүүлээгүй байна.</p>}
      <Field label={`Батлахын тулд «${c.tenant_name}» гэж бичнэ үү`}>
        {(id) => (
          <input
            id={id}
            className="nm-input"
            required
            maxLength={200}
            autoComplete="off"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        )}
      </Field>
      <ReasonField value={reason} onChange={setReason} />
    </FormDialog>
  );
}
