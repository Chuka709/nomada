'use client';
// Харилцагчийн суурилуулалтын ажил. Өөрөө үүсгэж чадахгүй үед манай дэмжлэг өмнөөс нь үүсгэнэ (ADR-0023).
import { useCallback, useState } from 'react';
import { dayFrom, installUrl, type Job, jobStatus, jobUnits, MAX_DAYS, MAX_JOB_UNITS } from '@/installations/job-text';
import { errorText } from '@/lib/api';
import { useLoad } from '@/lib/use-load';
import { Dialog } from '@/ui/dialogs';
import { Field } from '@/ui/fields';
import { FormDialog, ReasonField } from '@/ui/FormDialog';
import { Problem } from '@/ui/Problem';
import { Section } from '@/ui/Section';
import { Qr } from '@/ui/Qr';
import { whenText } from '@/ui/when';
import { cancelJob, createJob, extendJob, type Invite, listJobs, newInvite, type Unit } from './jobs-api';
import { LoginsDialog } from './LoginsDialog';
import { UnitPicker } from './UnitPicker';

type Open =
  { what: 'create' } | { what: 'link'; job: Job; invite: Invite } | { what: 'renew' | 'extend' | 'cancel' | 'logins'; job: Job };

export function JobsSection({
  tenant,
  customerWeb,
  onChanged,
}: {
  tenant: string;
  customerWeb: string;
  onChanged: (notice: string) => void;
}) {
  const [view, setView] = useState<'open' | 'closed'>('open');
  const load = useCallback(() => listJobs(tenant, view, null), [tenant, view]);
  const { data, error, reload } = useLoad(load);
  const [more, setMore] = useState<{ of: typeof data; jobs: Job[]; next: string | null } | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Open | null>(null);
  const [now] = useState(() => new Date());
  // «Цааш» ачаалсан мөр зөвхөн тухайн жагсаалтад хамаарна.
  const extra = more && more.of === data ? more : null;
  const jobs = data && [...data.data, ...(extra?.jobs ?? [])];
  const next = extra ? extra.next : (data?.next_after ?? null);

  const done = (notice: string) => {
    setOpen(null);
    reload();
    onChanged(notice);
  };
  const act = (what: 'renew' | 'extend' | 'cancel' | 'logins', label: string, job: Job) => (
    <button
      type="button"
      className="nm-btn nm-btn--ghost nm-btn--sm"
      aria-label={`${label}: ${job.installer_name}`}
      onClick={() => {
        setOpen({ what, job });
      }}
    >
      {label}
    </button>
  );

  return (
    <Section
      title="Суурилуулалтын ажил"
      action={
        <button
          type="button"
          className="nm-btn nm-btn--secondary nm-btn--sm"
          onClick={() => {
            setOpen({ what: 'create' });
          }}
        >
          Ажил үүсгэх
        </button>
      }
    >
      <div className="nm-segmented" role="group" aria-label="Аль ажлууд">
        {(['open', 'closed'] as const).map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={view === v}
            onClick={() => {
              setView(v);
            }}
          >
            {v === 'open' ? 'Нээлттэй' : 'Хаагдсан'}
          </button>
        ))}
      </div>
      {(error ?? moreError) && <Problem text={error ?? moreError ?? ''} onRetry={reload} />}
      {!data && !error && <p className="nm-muted">Ачаалж байна…</p>}
      {jobs?.length === 0 && (
        <p className="nm-muted">{view === 'open' ? 'Нээлттэй ажил алга.' : 'Хаагдсан ажил алга.'}</p>
      )}
      {jobs && jobs.length > 0 && (
        <div className="ad-table">
          <table className="nm-table ad-table--tall">
            <thead>
              <tr>
                <th>Суурилуулагч</th>
                <th>Машин</th>
                <th>Төлөв</th>
                <th>
                  <span className="nm-sr">Үйлдэл</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => {
                const s = jobStatus(j, (iso) => whenText(iso, now));
                const u = jobUnits(j);
                return (
                  <tr key={j.id}>
                    <td>
                      <span className="nm-strong">{j.installer_name}</span>
                      <span className="nm-muted nm-num">{j.installer_phone}</span>
                      {!j.by_support && <span className="nm-muted">Харилцагч үүсгэсэн</span>}
                    </td>
                    <td title={j.units.map((x) => x.name).join(', ')}>
                      <span>{u.names}</span>
                      {u.extra && <span className="nm-muted">{u.extra}</span>}
                      {j.note && <span className="nm-muted">{j.note}</span>}
                    </td>
                    <td>
                      <span className={s.bad ? 'ad-warn' : undefined}>{s.title}</span>
                      <span className="nm-muted nm-num">{s.detail}</span>
                    </td>
                    <td className="is-num">
                      {act('logins', 'Нэвтрэлт', j)}
                      {j.status !== 'done' && j.status !== 'cancelled' && (
                        <>
                          {j.status !== 'expired' &&
                            act('renew', j.status === 'accepted' ? 'PIN шинэчлэх' : 'Шинэ холбоос', j)}
                          {act('extend', 'Хугацаа', j)}
                          {act('cancel', 'Цуцлах', j)}
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {next && (
        <button
          type="button"
          className="nm-btn nm-btn--secondary nm-btn--sm"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setMoreError(null);
            listJobs(tenant, view, next)
              .then(
                (p) => {
                  setMore({ of: data, jobs: [...(extra?.jobs ?? []), ...p.data], next: p.next_after });
                },
                (err: unknown) => {
                  setMoreError(errorText(err));
                },
              )
              .finally(() => {
                setBusy(false);
              });
          }}
        >
          {busy ? 'Ачаалж байна…' : 'Цааш үзэх'}
        </button>
      )}

      {open?.what === 'create' && (
        <CreateDialog
          tenant={tenant}
          onClose={() => {
            setOpen(null);
          }}
          onCreated={(job, invite) => {
            setOpen({ what: 'link', job, invite });
          }}
        />
      )}
      {open?.what === 'link' && (
        <LinkDialog
          job={open.job}
          url={installUrl(customerWeb, open.invite.token)}
          expires={whenText(open.invite.expires_at, new Date())}
          onClose={() => {
            setView('open');
            done('');
          }}
        />
      )}
      {open?.what === 'logins' && (
        <LoginsDialog
          tenant={tenant}
          job={open.job}
          onClose={() => {
            setOpen(null);
          }}
        />
      )}
      {open !== null && open.what !== 'create' && open.what !== 'link' && open.what !== 'logins' && (
        <JobDialog
          what={open.what}
          job={open.job}
          tenant={tenant}
          onClose={() => {
            setOpen(null);
          }}
          onDone={done}
          onInvite={(invite) => {
            setOpen({ what: 'link', job: open.job, invite });
          }}
        />
      )}
    </Section>
  );
}

function DayField({ day, today, onChange }: { day: string; today: Date; onChange: (d: string) => void }) {
  return (
    <Field label="Дуусах өдөр" hint={`Энэ өдрийг дуустал. ${String(MAX_DAYS)} хоног хүртэл`}>
      {(id) => (
        <input
          id={id}
          className="nm-input nm-num"
          type="date"
          required
          min={dayFrom(today, 0)}
          max={dayFrom(today, MAX_DAYS)}
          value={day}
          onChange={(e) => {
            onChange(e.target.value);
          }}
        />
      )}
    </Field>
  );
}

function CreateDialog({
  tenant,
  onClose,
  onCreated,
}: {
  tenant: string;
  onClose: () => void;
  onCreated: (job: Job, invite: Invite) => void;
}) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [units, setUnits] = useState<Unit[]>([]);
  const [limit, setLimit] = useState('0');
  const [today] = useState(() => new Date());
  const [day, setDay] = useState(() => dayFrom(today, 7));
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  return (
    <FormDialog
      title="Суурилуулалтын ажил"
      action="Үүсгэж, холбоос авах"
      onClose={onClose}
      check={() => (units.length === 0 && Number(limit) === 0 ? 'Машин сонгох эсвэл шинэ машины тоо оруулна уу' : null)}
      submit={async () => {
        const r = await createJob(tenant, {
          installer_name: name.trim(),
          installer_phone: phone.trim(),
          unit_ids: units.map((u) => u.id),
          new_unit_limit: Number(limit),
          note: note.trim() || null,
          expires_on: day,
          reason,
        });
        onCreated(r.job, r.invite);
      }}
    >
      <div className="ad-pair">
        <Field label="Суурилуулагчийн нэр">
          {(id) => (
            <input
              id={id}
              className="nm-input"
              maxLength={100}
              required
              autoComplete="off"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          )}
        </Field>
        <Field label="Утас" hint="Энэ дугаараар нэвтэрнэ">
          {(id) => (
            <input
              id={id}
              className="nm-input nm-num"
              type="tel"
              maxLength={40}
              required
              autoComplete="off"
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value);
              }}
            />
          )}
        </Field>
      </div>
      <UnitPicker tenant={tenant} value={units} onChange={setUnits} max={MAX_JOB_UNITS} />
      <div className="ad-pair">
        <Field label="Шинэ машин" hint="Бүртгэлгүй машиныг аппаас нэмэх дээд тоо">
          {(id) => (
            <input
              id={id}
              className="nm-input nm-num"
              type="number"
              min={0}
              max={100}
              step={1}
              required
              value={limit}
              onChange={(e) => {
                setLimit(e.target.value);
              }}
            />
          )}
        </Field>
        <DayField day={day} today={today} onChange={setDay} />
      </div>
      <Field label="Заавар" optional>
        {(id) => (
          <textarea
            id={id}
            className="nm-input ad-textarea"
            rows={2}
            maxLength={1000}
            placeholder="Хаана, хэзээ очих, хэнтэй холбогдох"
            value={note}
            onChange={(e) => {
              setNote(e.target.value);
            }}
          />
        )}
      </Field>
      <ReasonField value={reason} onChange={setReason} />
    </FormDialog>
  );
}

function JobDialog({
  what,
  job,
  tenant,
  onClose,
  onDone,
  onInvite,
}: {
  what: 'renew' | 'extend' | 'cancel';
  job: Job;
  tenant: string;
  onClose: () => void;
  onDone: (notice: string) => void;
  onInvite: (invite: Invite) => void;
}) {
  // Ажлаа хүлээж авсан хүнд холбоос зөвхөн PIN-ээ мартсан үед хэрэгтэй.
  const forced = job.status === 'accepted';
  const [reset, setReset] = useState(forced);
  const [today] = useState(() => new Date());
  const [day, setDay] = useState(() => (job.status === 'expired' ? dayFrom(today, 7) : job.expires_on));
  const [reason, setReason] = useState('');
  const text = {
    renew: { title: forced ? 'PIN шинэчлэх холбоос' : 'Шинэ холбоос', action: 'Холбоос гаргах' },
    extend: { title: 'Ажлын хугацаа', action: 'Хадгалах' },
    cancel: { title: 'Ажлыг цуцлах уу?', action: 'Ажлыг цуцлах' },
  }[what];
  return (
    <FormDialog
      title={text.title}
      action={text.action}
      tone={what === 'cancel' ? 'danger' : 'primary'}
      onClose={onClose}
      submit={async () => {
        if (what === 'renew') onInvite(await newInvite(tenant, job.id, reset, reason));
        else if (what === 'extend') {
          const j = await extendJob(tenant, job.id, day, reason);
          onDone(`${j.installer_name}: ${j.expires_on}-ыг дуустал боллоо`);
        } else {
          await cancelJob(tenant, job.id, reason);
          onDone('Ажлыг цуцаллаа');
        }
      }}
    >
      {what === 'extend' && <DayField day={day} today={today} onChange={setDay} />}
      {what === 'cancel' && (
        <p>
          {job.installer_name} энэ ажлын машинуудыг цаашид харахгүй. Суурилуулсан төхөөрөмжүүд хэвээр ажиллана. Буцаах
          боломжгүй.
        </p>
      )}
      {what === 'renew' && !forced && (
        <>
          <p className="nm-muted">Өмнөх холбоос хүчингүй болно.</p>
          <label className="ad-check">
            <input
              type="checkbox"
              className="nm-check"
              checked={reset}
              onChange={(e) => {
                setReset(e.target.checked);
              }}
            />
            PIN-ээ мартсан
          </label>
        </>
      )}
      {what === 'renew' && reset && (
        <p>
          {job.installer_name} шинэ PIN тавимагц хуучин PIN, нэвтрэлт нь хаагдана. Утас нь өөрийнх нь эсэхийг эхлээд
          лавлаарай.
        </p>
      )}
      <ReasonField value={reason} onChange={setReason} />
    </FormDialog>
  );
}

function LinkDialog({ job, url, expires, onClose }: { job: Job; url: string; expires: string; onClose: () => void }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <Dialog title="Холбоос бэлэн" onClose={onClose}>
      <div className="nm-dialog__body ad-form">
        <Qr text={url} />
        <p>
          {job.installer_name} утасныхаа камераар уншуулна, эсвэл холбоосыг хуулж илгээнэ. Нэвтрэх нэр нь{' '}
          <b className="nm-num">{job.installer_phone}</b>.
        </p>
        <p className="nm-muted">{expires} хүртэл, нэг удаа ажиллана. Цонхыг хаасны дараа дахин харуулахгүй.</p>
        {copied === false && (
          <p className="ad-warn" role="alert">
            Хуулж чадсангүй. Холбоосыг сонгож хуулна уу: <span className="ad-url">{url}</span>
          </p>
        )}
      </div>
      <div className="nm-dialog__footer">
        <button
          type="button"
          className="nm-btn nm-btn--secondary"
          onClick={() => {
            navigator.clipboard.writeText(url).then(
              () => {
                setCopied(true);
              },
              () => {
                setCopied(false);
              },
            );
          }}
        >
          {copied ? 'Хуулагдлаа' : 'Холбоос хуулах'}
        </button>
        <button type="button" className="nm-btn nm-btn--primary" onClick={onClose}>
          Болсон
        </button>
      </div>
    </Dialog>
  );
}
