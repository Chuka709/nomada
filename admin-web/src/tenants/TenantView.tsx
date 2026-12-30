'use client';
import Link from 'next/link';
import { useCallback, useState } from 'react';
import { InvoicesSection } from '@/billing/InvoicesSection';
import { ModulesSection } from '@/billing/ModulesSection';
import { JobsSection } from '@/jobs/JobsSection';
import { dayFrom } from '@/installations/job-text';
import { useLoad } from '@/lib/use-load';
import { useCan } from '@/shell/staff';
import { Field } from '@/ui/fields';
import { FormDialog, ReasonField } from '@/ui/FormDialog';
import { Problem } from '@/ui/Problem';
import { Section } from '@/ui/Section';
import { UsageSection } from '@/usage/UsageSection';
import { ClosingSection } from './ClosingSection';
import { DataExportSection } from './DataExportSection';
import { HistorySection } from './HistorySection';
import { LimitField } from './LimitField';
import { SupportViewSection } from './SupportViewSection';
import { StatusTag } from './StatusTag';
import { monthText, nearLimit, STATUS_EFFECT, STATUS_LABEL, timezoneLabel } from './tenant-text';
import {
  getTenant,
  inviteOwner,
  listClosings,
  resetOwnerMfa,
  type Status,
  STATUSES,
  type TenantDetail,
  setRuleLimit,
  updateTenant,
} from './tenants-api';

type Open = 'edit' | 'rules' | 'status' | 'owner' | null;

export function TenantView({ id, customerWeb }: { id: string; customerWeb: string }) {
  const load = useCallback(() => getTenant(id), [id]);
  const { data: t, error, reload } = useLoad(load);
  const loadClosing = useCallback(async () => (await listClosings()).find((c) => c.tenant_id === id) ?? null, [id]);
  const { data: closing, error: closingError, reload: reloadClosing } = useLoad(loadClosing);
  // Устгахыг баталснаас хойш энэ байгууллагад юу ч нэмж, сэргээж болохгүй.
  const locked = closing !== null && closing.state !== 'waiting';
  const canUpdate = useCan('tenants.update');
  const canInvite = useCan('tenants.invite_owner');
  const canBilling = useCan('billing.view');
  const canInstall = useCan('installations.manage');
  const canExport = useCan('data_exports.send');
  const canView = useCan('support_view.start');
  const [open, setOpen] = useState<Open>(null);
  const [lost, setLost] = useState<{ name: string; email: string } | null>(null);
  const [notice, setNotice] = useState('');
  const [version, setVersion] = useState(0);

  const close = () => {
    setOpen(null);
    setLost(null);
  };
  const changed = useCallback(
    (text: string) => {
      setOpen(null);
      setLost(null);
      setNotice(text);
      setVersion((n) => n + 1);
      reload();
      reloadClosing();
    },
    [reload, reloadClosing],
  );
  const button = (what: Exclude<Open, null>, label: string) => (
    <button
      type="button"
      className="nm-btn nm-btn--secondary nm-btn--sm"
      onClick={() => {
        setNotice('');
        setOpen(what);
      }}
    >
      {label}
    </button>
  );

  if (!t) {
    return error ? (
      <Problem text={error} onRetry={reload} />
    ) : (
      <p className="ad-page nm-muted" role="status">
        Ачаалж байна…
      </p>
    );
  }
  // Эзэн нэвтэрсэн бол солих нь тэдний өөрсдийн хэрэг: API ч 409 буцаана.
  const joined = t.owners.some((o) => o.joined);
  return (
    <div className="ad-page">
      <nav className="nm-crumbs" aria-label="Зам">
        <Link href="/tenants">Харилцагч</Link>
      </nav>
      <header className="ad-head">
        <h1>
          {t.name} <StatusTag status={t.status} />
        </h1>
        {canUpdate && !locked && (
          <div className="ad-head__actions">
            {button('status', 'Төлөв солих')}
            {button('edit', 'Засах')}
          </div>
        )}
      </header>
      <p className="ad-notice" role="status" aria-live="polite">
        {notice}
      </p>
      {error && <Problem text={error} onRetry={reload} />}
      {t.status !== 'active' && !locked && <p className="ad-effect">{STATUS_EFFECT[t.status]}</p>}
      {closingError && <Problem text={closingError} onRetry={reloadClosing} />}
      {closing && <ClosingSection closing={closing} reload={reloadClosing} onConfirmed={changed} />}
      <div className="ad-cols">
        <Section title="Бүртгэл" action={canUpdate && !locked && button('rules', 'Дүрмийн хязгаар')}>
          <dl className="nm-dl">
            <dt>Машин</dt>
            <dd>
              {t.units} / {t.unit_limit}
              {nearLimit(t) && <span className="ad-warn"> лимит дөхсөн</span>}
            </dd>
            <dt>Төхөөрөмж</dt>
            <dd>{t.active_devices}</dd>
            <dt>Дүрмийн ачаалал</dt>
            <dd>
              {t.rule_load.cost} / {t.rule_load.limit}
              {t.rule_load.cost >= t.rule_load.limit * 0.8 && <span className="ad-warn"> дөхсөн</span>}
            </dd>
            <dt>Цагийн бүс</dt>
            <dd>{timezoneLabel(t.timezone)}</dd>
            <dt>Бүртгэсэн</dt>
            <dd>{dayFrom(new Date(t.created_at), 0)}</dd>
          </dl>
        </Section>
        <Section
          title="Эзэн"
          action={
            canInvite && !joined && !locked && button('owner', t.owners.length > 0 ? 'Дахин урих' : 'Эзнийг урих')
          }
        >
          {t.owners.length === 0 ? (
            <p className="nm-muted">Эзэн урьж амжаагүй. Урих хүртэл хэн ч нэвтэрч чадахгүй.</p>
          ) : (
            <ul className="ad-owners">
              {t.owners.map((o) => (
                <li key={o.email ?? o.name}>
                  <span className="nm-strong">{o.name}</span>
                  <span>{o.email}</span>
                  <span className="nm-muted">
                    {o.status !== 'active' ? 'Хаагдсан' : o.joined ? 'Нэвтэрсэн' : 'Урилга хүлээж байна'}
                  </span>
                  {canInvite && !locked && o.status === 'active' && o.joined && o.email && (
                    <button
                      type="button"
                      className="nm-btn nm-btn--secondary nm-btn--sm"
                      onClick={() => {
                        setNotice('');
                        setLost({ name: o.name, email: o.email ?? '' });
                      }}
                    >
                      Хоёр шатлалтыг сэргээх
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Section>
        <Section title="Төлбөрт тоологдсон машин">
          {t.months.length === 0 ? (
            <p className="nm-muted">Одоогоор бүртгэл алга.</p>
          ) : (
            <table className="nm-table ad-months">
              <thead>
                <tr>
                  <th>Сар</th>
                  <th className="is-num">Машин</th>
                </tr>
              </thead>
              <tbody>
                {t.months.map((m) => (
                  <tr key={m.month}>
                    <td>{monthText(m.month)}</td>
                    <td className="is-num">{m.units}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="nm-muted ad-note">Сард нэг өдөр ч бүртгэлтэй байсан машин бүтэн тоологдоно.</p>
        </Section>
      </div>
      <UsageSection tenant={id} />
      {canBilling && !locked && <ModulesSection tenant={id} onChanged={changed} />}
      {canBilling && <InvoicesSection tenant={id} name={t.name} onChanged={changed} />}
      {canInstall && !locked && <JobsSection tenant={id} customerWeb={customerWeb} onChanged={changed} />}
      {canView && !locked && <SupportViewSection tenant={id} onChanged={changed} />}
      {canExport && !locked && <DataExportSection tenant={id} onChanged={changed} />}
      <HistorySection key={version} tenant={id} />

      {open === 'edit' && <EditDialog tenant={t} onClose={close} onDone={changed} />}
      {open === 'rules' && <RuleLimitDialog tenant={t} onClose={close} onDone={changed} />}
      {open === 'status' && <StatusDialog tenant={t} onClose={close} onDone={changed} />}
      {open === 'owner' && <OwnerDialog tenant={t} onClose={close} onDone={changed} />}
      {lost && <LostPhoneDialog tenant={t} owner={lost} onClose={close} onDone={changed} />}
    </div>
  );
}

interface DialogProps {
  tenant: TenantDetail;
  onClose: () => void;
  onDone: (notice: string) => void;
}

function EditDialog({ tenant: t, onClose, onDone }: DialogProps) {
  const [name, setName] = useState(t.name);
  const [limit, setLimit] = useState(String(t.unit_limit));
  const [reason, setReason] = useState('');
  return (
    <FormDialog
      title="Мэдээлэл засах"
      action="Хадгалах"
      onClose={onClose}
      check={() => (name.trim() === t.name && Number(limit) === t.unit_limit ? 'Өөрчлөлт алга' : null)}
      submit={async () => {
        await updateTenant(t.id, { name: name.trim(), unit_limit: Number(limit), reason });
        onDone('Хадгаллаа');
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
      <LimitField
        value={limit}
        onChange={setLimit}
        hint={
          Number(limit) < t.units
            ? `Одоо ${String(t.units)} машинтай: байгаа нь үлдэнэ, шинээр нэмж чадахгүй`
            : `Одоо ${String(t.units)} машинтай`
        }
      />
      <ReasonField value={reason} onChange={setReason} />
    </FormDialog>
  );
}

function RuleLimitDialog({ tenant: t, onClose, onDone }: DialogProps) {
  const now = t.rule_load.custom ? t.rule_load.limit : null;
  const [limit, setLimit] = useState(now === null ? '' : String(now));
  const [reason, setReason] = useState('');
  const next = limit.trim() === '' ? null : Number(limit);
  return (
    <FormDialog
      title="Дүрмийн ачааллын хязгаар"
      action="Хадгалах"
      onClose={onClose}
      check={() => (next === now ? 'Өөрчлөлт алга' : null)}
      submit={async () => {
        await setRuleLimit(t.id, { limit: next, reason });
        onDone('Хязгаарыг хадгаллаа');
      }}
    >
      <Field
        label="Хязгаар"
        hint={`Хоосон бол машины тооноос: машин бүрд 20, хамгийн багадаа 1000. Одоо ${String(t.rule_load.rules)} дүрэм ${String(t.rule_load.cost)} эзэлж байна; хязгаарыг бууруулахад байгаа дүрэм ажилласаар байна`}
      >
        {(id) => (
          <input
            id={id}
            className="nm-input nm-num"
            type="number"
            min={0}
            max={10_000_000}
            step={1}
            value={limit}
            onChange={(e) => {
              setLimit(e.target.value);
            }}
          />
        )}
      </Field>
      <ReasonField value={reason} onChange={setReason} />
    </FormDialog>
  );
}

function StatusDialog({ tenant: t, onClose, onDone }: DialogProps) {
  const [status, setStatus] = useState<Status>(t.status);
  const [reason, setReason] = useState('');
  return (
    <FormDialog
      title="Төлөв солих"
      action={status === 'active' ? 'Нээх' : 'Хаах'}
      tone={status === 'active' ? 'primary' : 'danger'}
      onClose={onClose}
      check={() => (status === t.status ? 'Өөр төлөв сонгоно уу' : null)}
      submit={async () => {
        await updateTenant(t.id, { status, reason });
        onDone(`Төлөв: ${STATUS_LABEL[status]}`);
      }}
    >
      <fieldset className="ad-choice">
        <legend className="nm-sr">Төлөв</legend>
        {STATUSES.map((s) => (
          <label key={s}>
            <input
              type="radio"
              name="status"
              checked={status === s}
              onChange={() => {
                setStatus(s);
              }}
            />
            <span>
              <span className="nm-strong">
                {STATUS_LABEL[s]}
                {s === t.status && ' (одоогийн)'}
              </span>
              <span className="nm-muted">{STATUS_EFFECT[s]}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <ReasonField value={reason} onChange={setReason} />
    </FormDialog>
  );
}

function LostPhoneDialog({
  tenant: t,
  owner,
  onClose,
  onDone,
}: DialogProps & { owner: { name: string; email: string } }) {
  const [reason, setReason] = useState('');
  return (
    <FormDialog
      title={`${owner.name}: хоёр шатлалтыг сэргээх`}
      action="Сэргээх"
      onClose={onClose}
      submit={async () => {
        const r = await resetOwnerMfa(t.id, { email: owner.email, reason });
        onDone(
          r.email_sent
            ? `Хуучин аппыг салгаж, ${owner.email} хаяг руу холбоос илгээлээ`
            : 'Хуучин аппыг салгалаа. И-мэйл явсныг баталж чадсангүй: ирсэн эсэхийг асууж, ирээгүй бол дахин илгээнэ үү',
        );
      }}
    >
      <p className="nm-muted">
        Байгууллагад нь өөр удирдах хүн байвал тэр хүн сэргээнэ. Бүртгэлтэй утас руу нь залгаж, өөрөө мөн эсэхийг
        баталсны дараа л үргэлжлүүлнэ үү.
      </p>
      <p className="nm-muted">
        Бүх төхөөрөмжөөсөө гарна. Нууц үг, шинэ утасны аппаа тохируулах холбоос {owner.email} хаяг руу очно. Шалтгаан
        байгууллагын үйлдлийн бүртгэлд харагдана. Гээсэн утсанд ирэх мэдэгдлийг зогсоохын тулд эзэн нэвтэрмэгцээ «Бусад
        бүх төхөөрөмжөөс гарах» дарна.
      </p>
      <ReasonField value={reason} onChange={setReason} />
    </FormDialog>
  );
}

function OwnerDialog({ tenant: t, onClose, onDone }: DialogProps) {
  const [name, setName] = useState(t.owners[0]?.name ?? '');
  const [email, setEmail] = useState(t.owners[0]?.email ?? '');
  const [reason, setReason] = useState('');
  return (
    <FormDialog
      title={t.owners.length > 0 ? 'Эзнийг дахин урих' : 'Эзнийг урих'}
      action="Урилга илгээх"
      onClose={onClose}
      submit={async () => {
        const r = await inviteOwner(t.id, { name: name.trim(), email: email.trim(), reason });
        onDone(
          r.email_sent
            ? `Урилгыг ${email.trim()} хаяг руу илгээлээ`
            : 'Бүртгэл үүслээ. И-мэйл явсныг баталж чадсангүй: ирээгүй бол «Дахин урих»-аар дахин илгээнэ үү',
        );
      }}
    >
      <p className="nm-muted">
        {t.owners.length > 0
          ? 'Өмнөх урилга хүчингүй болно.'
          : 'Нууц үг, хоёр шатлалт нэвтрэлтээ тохируулах холбоос и-мэйлээр очно.'}
      </p>
      <Field label="Нэр">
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
      <Field label="И-мэйл">
        {(id) => (
          <input
            id={id}
            className="nm-input"
            type="email"
            required
            maxLength={254}
            autoComplete="off"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
            }}
          />
        )}
      </Field>
      <ReasonField value={reason} onChange={setReason} />
    </FormDialog>
  );
}
