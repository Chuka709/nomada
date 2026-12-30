'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ITEM_ABOUT, ITEM_LABEL, type Module, MODULES } from '@/billing/module-text';
import { dayFrom } from '@/installations/job-text';
import { useLoad } from '@/lib/use-load';
import { useCan } from '@/shell/staff';
import { Field } from '@/ui/fields';
import { FormDialog, ReasonField } from '@/ui/FormDialog';
import { Problem } from '@/ui/Problem';
import { LimitField } from './LimitField';
import { StatusTag } from './StatusTag';
import { filterTenants, nearLimit, STATUS_LABEL, TIMEZONES } from './tenant-text';
import { createTenant, listClosings, listTenants, type Status, STATUSES } from './tenants-api';

export function TenantsView() {
  const { data, error, reload } = useLoad(listTenants);
  const { data: closings, error: closingsError, reload: reloadClosings } = useLoad(listClosings);
  const purged = new Set(closings?.filter((c) => c.state === 'done').map((c) => c.tenant_id));
  const ready = closings?.filter((c) => c.ready) ?? [];
  const canFlags = useCan('flags.manage');
  const canCreate = useCan('tenants.create');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<Status | ''>('');
  const [adding, setAdding] = useState(false);
  const rows = data && filterTenants(data, q, status);
  const units = data?.reduce((n, t) => n + t.units, 0) ?? 0;

  return (
    <div className="ad-page">
      <header className="ad-head">
        <div>
          <h1>Харилцагч</h1>
          {data && (
            <p className="nm-muted nm-num">
              {data.length} байгууллага, нийт {units} машин
            </p>
          )}
        </div>
        <div className="ad-head__actions">
          {canFlags && (
            <Link href="/flags" className="nm-btn nm-btn--secondary">
              Туршилтын функц
            </Link>
          )}
          <Link href="/usage" className="nm-btn nm-btn--secondary">
            Хэрэглээ
          </Link>
          {canCreate && (
            <button
              type="button"
              className="nm-btn nm-btn--primary"
              onClick={() => {
                setAdding(true);
              }}
            >
              Харилцагч нэмэх
            </button>
          )}
        </div>
      </header>
      {data && (
        <div className="ad-filter">
          <input
            type="search"
            className="nm-input"
            placeholder="Байгууллагын нэр"
            aria-label="Байгууллагын нэрээр хайх"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
            }}
          />
          <div className="nm-segmented" role="group" aria-label="Төлөв">
            {(['', ...STATUSES] as const).map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={status === s}
                onClick={() => {
                  setStatus(s);
                }}
              >
                {s === '' ? 'Бүгд' : STATUS_LABEL[s]}
                <span className="nm-count">{filterTenants(data, '', s).length}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {closingsError && <Problem text={closingsError} onRetry={reloadClosings} />}
      {ready.length > 0 && (
        <p className="ad-effect">
          Өгөгдлийг нь устгах хугацаа болсон:{' '}
          {ready.map((c, i) => (
            <span key={c.tenant_id}>
              {i > 0 && ', '}
              <Link href={`/tenants/${c.tenant_id}`} className="ad-link">
                {c.tenant_name}
              </Link>
            </span>
          ))}
        </p>
      )}
      {error && <Problem text={error} onRetry={reload} />}
      {!data && !error && (
        <p className="nm-muted" role="status">
          Ачаалж байна…
        </p>
      )}
      {rows?.length === 0 && (
        <div className="nm-empty">
          <p>{data?.length === 0 ? 'Харилцагч бүртгэгдээгүй байна' : 'Хайлтад тохирох харилцагч алга'}</p>
        </div>
      )}
      {rows && rows.length > 0 && (
        <div className="ad-table">
          <table className="nm-table">
            <thead>
              <tr>
                <th>Байгууллага</th>
                <th>Төлөв</th>
                <th className="is-num">Машин</th>
                <th className="is-num">Лимит</th>
                <th className="is-num">Төхөөрөмж</th>
                <th className="is-num">Бүртгэсэн</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id}>
                  <td>
                    <Link href={`/tenants/${t.id}`} className="ad-link">
                      {t.name}
                    </Link>
                  </td>
                  <td>
                    {purged.has(t.id) ? (
                      <span className="nm-tag">Өгөгдлийг устгасан</span>
                    ) : (
                      <StatusTag status={t.status} />
                    )}
                  </td>
                  <td className="is-num">{t.units}</td>
                  <td className={nearLimit(t) ? 'is-num ad-warn' : 'is-num'}>{t.unit_limit}</td>
                  <td className="is-num">{t.active_devices}</td>
                  <td className="is-num nm-muted">{dayFrom(new Date(t.created_at), 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {adding && (
        <CreateDialog
          onClose={() => {
            setAdding(false);
          }}
        />
      )}
    </div>
  );
}

function CreateDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [limit, setLimit] = useState('');
  const [zone, setZone] = useState<string>(TIMEZONES[0].id);
  const [modules, setModules] = useState<Module[]>([]);
  const [reason, setReason] = useState('');
  return (
    <FormDialog
      title="Шинэ харилцагч"
      action="Үүсгэх"
      onClose={onClose}
      submit={async () => {
        const id = await createTenant({
          name: name.trim(),
          unit_limit: Number(limit),
          timezone: zone,
          modules,
          reason,
        });
        router.push(`/tenants/${id}`);
      }}
    >
      <Field label="Байгууллагын нэр">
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
      <LimitField value={limit} onChange={setLimit} hint="Гэрээнд заасан машины дээд тоо" />
      <Field label="Цагийн бүс" hint="Тайлан, төлбөрийн сар энэ цагаар бодогдоно. Дараа нь өөрчлөхгүй">
        {(id) => (
          <select
            id={id}
            className="nm-select"
            value={zone}
            onChange={(e) => {
              setZone(e.target.value);
            }}
          >
            {TIMEZONES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        )}
      </Field>
      <fieldset className="ad-choice">
        <legend className="nm-field__label">Гэрээнд орсон модуль</legend>
        {MODULES.map((m) => (
          <label key={m}>
            <input
              type="checkbox"
              checked={modules.includes(m)}
              onChange={(e) => {
                setModules(e.target.checked ? [...modules, m] : modules.filter((x) => x !== m));
              }}
            />
            <span>
              <span>{ITEM_LABEL[m]}</span>
              <span className="nm-muted">{ITEM_ABOUT[m]}</span>
            </span>
          </label>
        ))}
        <p className="nm-field__hint">Сонгоогүй бол зөвхөн үндсэн хэсэг. Дараа нь асааж болно</p>
      </fieldset>
      <ReasonField value={reason} onChange={setReason} />
    </FormDialog>
  );
}
