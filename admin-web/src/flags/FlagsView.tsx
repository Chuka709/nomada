'use client';
// Туршилтын функц (ADR-0029): эхлээд цөөн байгууллагад, дараа нь бүгдэд.
import Link from 'next/link';
import { useCallback, useState } from 'react';
import { useLoad } from '@/lib/use-load';
import { listTenants } from '@/tenants/tenants-api';
import { Field } from '@/ui/fields';
import { FormDialog, ReasonField } from '@/ui/FormDialog';
import { Problem } from '@/ui/Problem';
import { Section } from '@/ui/Section';
import { type Flag, flagState, listFlags, setFlag } from './flags-api';

interface Change {
  flag: Flag;
  enabled: boolean;
  /** `null` — бүгдэд; `pick` — байгууллагыг цонхонд сонгоно. */
  tenant: { id: string; name: string } | null | 'pick';
}

export function FlagsView() {
  const { data, error, reload } = useLoad(listFlags);
  const [open, setOpen] = useState<Change | null>(null);
  const [notice, setNotice] = useState('');

  return (
    <div className="ad-page">
      <nav className="nm-crumbs" aria-label="Зам">
        <Link href="/tenants">Харилцагч</Link>
      </nav>
      <header className="ad-head">
        <div>
          <h1>Туршилтын функц</h1>
          <p className="nm-muted">
            Шинэ функцийг эхлээд цөөн байгууллагад асааж шалгаад, дараа нь бүгдэд нээнэ. Өөрчлөлт шууд үйлчилнэ.
          </p>
        </div>
      </header>
      <p className="ad-notice" role="status">
        {notice}
      </p>
      {error && <Problem text={error} onRetry={reload} />}
      {!data && !error && <p className="nm-muted">Ачаалж байна…</p>}
      {data?.length === 0 && <p className="nm-muted">Одоогоор туршиж байгаа функц алга.</p>}
      {data?.map((f) => (
        <Section
          key={f.key}
          title={f.title}
          action={
            <span className={f.everyone || f.tenants.length > 0 ? 'nm-tag ad-tag--active' : 'nm-tag'}>
              {flagState(f)}
            </span>
          }
        >
          <p>{f.about}</p>
          <p className="nm-muted">
            Хариуцагч: {f.owner}.{' '}
            {f.overdue ? (
              <span className="ad-warn">Кодоос арилгах хугацаа {f.remove_by}-нд өнгөрсөн</span>
            ) : f.remove_by ? (
              `Кодоос арилгах хугацаа: ${f.remove_by}`
            ) : (
              'Байнгын тохиргоо.'
            )}
          </p>
          {f.tenants.length > 0 && (
            <ul className="fl-tenants" aria-label={f.everyone ? 'Бүгдээс буцаахад асаалттай үлдэх' : 'Асаалттай'}>
              {f.tenants.map((t) => (
                <li key={t.id}>
                  <Link href={`/tenants/${t.id}`} className="ad-link">
                    {t.name}
                  </Link>
                  <button
                    type="button"
                    className="nm-btn nm-btn--ghost nm-btn--sm"
                    aria-label={`Унтраах: ${t.name}`}
                    onClick={() => {
                      setOpen({ flag: f, enabled: false, tenant: t });
                    }}
                  >
                    Унтраах
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="fl-actions">
            {!f.everyone && (
              <button
                type="button"
                className="nm-btn nm-btn--secondary nm-btn--sm"
                onClick={() => {
                  setOpen({ flag: f, enabled: true, tenant: 'pick' });
                }}
              >
                Байгууллагад асаах
              </button>
            )}
            <button
              type="button"
              className="nm-btn nm-btn--ghost nm-btn--sm"
              onClick={() => {
                setOpen({ flag: f, enabled: !f.everyone, tenant: null });
              }}
            >
              {f.everyone ? 'Бүгдээс буцаах' : 'Бүгдэд нээх'}
            </button>
          </div>
        </Section>
      ))}
      {open && (
        <ChangeDialog
          change={open}
          onClose={() => {
            setOpen(null);
          }}
          onDone={(text) => {
            setOpen(null);
            setNotice(text);
            reload();
          }}
        />
      )}
    </div>
  );
}

function ChangeDialog({
  change: { flag, enabled, tenant },
  onClose,
  onDone,
}: {
  change: Change;
  onClose: () => void;
  onDone: (notice: string) => void;
}) {
  const [picked, setPicked] = useState('');
  const [reason, setReason] = useState('');
  const picking = tenant === 'pick';
  const load = useCallback(
    async () =>
      picking
        ? (await listTenants()).filter((t) => t.status !== 'suspended' && !flag.tenants.some((x) => x.id === t.id))
        : [],
    [picking, flag],
  );
  const { data: choices, error } = useLoad(load);
  const where = tenant === null ? 'бүгдэд' : picking ? 'байгууллагад' : tenant.name;
  const left = flag.tenants.length;

  return (
    <FormDialog
      title={`${flag.title}: ${tenant === null ? (enabled ? 'бүгдэд нээх' : 'бүгдээс буцаах') : enabled ? 'асаах' : 'унтраах'}`}
      action={enabled ? (tenant === null ? 'Бүгдэд нээх' : 'Асаах') : tenant === null ? 'Буцаах' : 'Унтраах'}
      tone={enabled ? 'primary' : 'danger'}
      onClose={onClose}
      submit={async () => {
        const id = tenant === null ? null : picking ? picked : tenant.id;
        await setFlag(flag.key, { tenant_id: id, enabled, reason });
        const name = picking ? (choices?.find((t) => t.id === id)?.name ?? where) : where;
        onDone(
          tenant === null
            ? `${flag.title}: ${enabled ? 'бүгдэд нээлээ' : 'бүгдээс буцаалаа'}`
            : `${flag.title}: ${name}, ${enabled ? 'асаалаа' : 'унтраалаа'}`,
        );
      }}
    >
      {picking ? (
        <Field label="Байгууллага" error={error ?? undefined}>
          {(id) => (
            <select
              id={id}
              className="nm-input"
              required
              value={picked}
              onChange={(e) => {
                setPicked(e.target.value);
              }}
            >
              <option value="">{choices ? 'Сонгоно уу' : 'Ачаалж байна…'}</option>
              {choices?.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          )}
        </Field>
      ) : (
        <p className="nm-muted">
          {tenant !== null
            ? flag.everyone
              ? `${tenant.name}: функц бүгдэд нээлттэй тул одоохондоо харагдсаар байна.`
              : `${tenant.name} энэ функцийг цаашид харахгүй. Өгөгдөл устахгүй.`
            : enabled
              ? 'Одоо байгаа болон шинээр нэмэгдэх бүх байгууллагад харагдана.'
              : left > 0
                ? `Тусад нь асаасан ${String(left)} байгууллагаас бусад нь харахаа болино. Өгөгдөл устахгүй.`
                : 'Бүх байгууллага харахаа болино. Өгөгдөл устахгүй.'}
        </p>
      )}
      <ReasonField value={reason} onChange={setReason} />
    </FormDialog>
  );
}
