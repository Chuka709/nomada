'use client';

// Тохиргоо → Суурилуулалт (ADR-0023): ажил үүсгэж, суурилуулагчид нэг удаагийн холбоос өгнө.
import { rich } from '@/i18n/rich';
import { t } from '@/i18n/t';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { whenText } from '@/alerts/alert-list';
import { PickList } from '@/alerts/PickList';
import { GeofencesError } from '@/geofences/geofence-api';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { Confirm, Dialog } from '@/ui/dialogs';
import { Field } from '@/ui/fields';
import { Qr } from '@/ui/Qr';
import { loadDriverAccess } from '@/drivers/drivers-api';
import { type BriefUnit, buildTree, type GroupNode, listBriefUnits, listGroups } from '@/units/groups-api';
import {
  cancelJob,
  createJob,
  dayFrom,
  extendJob,
  hasResult,
  installUrl,
  type Invite,
  type Job,
  jobStatus,
  jobUnits,
  listJobs,
  MAX_DAYS,
  MAX_JOB_UNITS,
  newInvite,
} from './jobs-api';
import ResultDialog from './ResultDialog';

type View = 'open' | 'closed';
type Open =
  | { what: 'create' }
  | { what: 'link'; name: string; phone: string; invite: Invite }
  | { what: 'result' | 'renew' | 'extend' | 'cancel'; job: Job };
type OnError = (err: unknown) => string;

export default function InstallationsSettings() {
  const { block, handle } = useSettingsErrors();
  const [view, setView] = useState<View>('open');
  const [list, setList] = useState<{ view: View; jobs: Job[]; next: string | null } | null>(null);
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [notice, setNotice] = useState('');
  const [more, setMore] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    listJobs(view).then(
      (p) => {
        if (cancelled) return;
        setList({ view, jobs: p.data, next: p.next_after });
        setFailed(null);
      },
      (err: unknown) => {
        if (!cancelled)
          setFailed({ text: handle(err), forbidden: err instanceof GeofencesError && err.status === 403 });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [view, reload, handle]);
  const refresh = useCallback(() => {
    setReload((n) => n + 1);
  }, []);
  const show = (o: Open) => {
    setNotice('');
    setOpen(o);
  };
  const close = () => {
    setOpen(null);
    refresh();
  };
  const done = (text: string) => {
    close();
    setNotice(text);
  };
  const jobs = list?.view === view ? list.jobs : null;
  const now = new Date();

  return (
    <section className="settings-main" aria-labelledby="in-title">
      <header className="settings-main__head">
        <div>
          <h1 id="in-title">{t('Суурилуулалт')}</h1>
          <p className="nm-muted">
            {t(
              'Суурилуулагчид ажил өгвөл утаснаасаа зөвхөн тэр ажлын машинуудыг, хугацаа нь дуустал харна. Танай ажилтан ч, гадны хүн ч байж болно.',
            )}
          </p>
        </div>
        {!failed?.forbidden && !block && (
          <button
            type="button"
            className="nm-btn nm-btn--primary nm-btn--sm"
            onClick={() => {
              show({ what: 'create' });
            }}
          >
            {t('Ажил үүсгэх')}
          </button>
        )}
      </header>
      <p className="settings-main__notice" role="status" aria-live="polite">
        {notice}
      </p>
      {block && <TenantBlockedNotice block={block} />}
      {!block && !failed?.forbidden && (
        <div className="nm-segmented in-view" role="group" aria-label={t('Аль ажлууд')}>
          {(['open', 'closed'] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              onClick={() => {
                setView(v);
                setNotice('');
              }}
            >
              {v === 'open' ? t('Нээлттэй') : t('Хаагдсан')}
            </button>
          ))}
        </div>
      )}
      {!block && failed !== null && (
        <div className="nm-empty" role="alert">
          <p>{failed.forbidden ? t('Машин тохируулах эрхтэй хүн суурилуулалтын ажил үүсгэнэ') : failed.text}</p>
          {!failed.forbidden && (
            <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" onClick={refresh}>
              {t('Дахин оролдох')}
            </button>
          )}
        </div>
      )}
      {!block && !failed && jobs === null && <p className="nm-muted">{t('Ачаалж байна…')}</p>}
      {!block && !failed && jobs?.length === 0 && (
        <div className="nm-empty">
          <p className="nm-strong">{view === 'open' ? t('Нээлттэй ажил алга') : t('Хаагдсан ажил алга')}</p>
          {view === 'open' && (
            <p className="nm-muted">{t('Төхөөрөмж суурилуулах машинаа сонгоод суурилуулагчид холбоос илгээнэ.')}</p>
          )}
        </div>
      )}
      {!block && !failed && jobs !== null && jobs.length > 0 && (
        <div className="ar-scroll">
          <table className="nm-table uf-table ar-table">
            <thead>
              <tr>
                <th>{t('Суурилуулагч')}</th>
                <th>{t('Машин#олон')}</th>
                <th>{t('Төлөв')}</th>
                <th>
                  <span className="nm-sr">{t('Үйлдэл')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => (
                <JobRow key={j.id} job={j} now={now} onOpen={show} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!block && !failed && jobs !== null && list?.next && (
        <button
          type="button"
          className="nm-btn nm-btn--secondary nm-btn--sm in-more"
          disabled={more}
          onClick={() => {
            setMore(true);
            listJobs(view, list.next)
              .then(
                (p) => {
                  // Энэ хооронд өөр жагсаалт руу шилжсэн, шинэчилсэн бол нэмэхгүй.
                  setList((cur) => (cur === list ? { view, jobs: [...cur.jobs, ...p.data], next: p.next_after } : cur));
                },
                (err: unknown) => {
                  setNotice(handle(err));
                },
              )
              .finally(() => {
                setMore(false);
              });
          }}
        >
          {more ? t('Ачаалж байна…') : t('Цааш үзэх')}
        </button>
      )}

      {open?.what === 'create' && (
        <CreateDialog
          onClose={close}
          onError={handle}
          onCreated={(job, invite) => {
            setView('open');
            setOpen({ what: 'link', name: job.installer_name, phone: job.installer_phone, invite });
          }}
        />
      )}
      {open?.what === 'result' && <ResultDialog job={open.job} onClose={close} onError={handle} />}
      {open?.what === 'link' && <LinkDialog {...open} onClose={close} />}
      {open?.what === 'renew' && (
        <RenewDialog
          job={open.job}
          onClose={close}
          onError={handle}
          onDone={(invite) => {
            setOpen({ what: 'link', name: open.job.installer_name, phone: open.job.installer_phone, invite });
          }}
        />
      )}
      {open?.what === 'extend' && (
        <ExtendDialog
          job={open.job}
          onClose={close}
          onError={handle}
          onDone={(j) => {
            setView('open');
            done(t('{0}: {1}-ыг дуустал боллоо', j.installer_name, j.expires_on));
          }}
        />
      )}
      {open?.what === 'cancel' && (
        <Confirm
          title={t('Ажлыг цуцлах уу?')}
          text={t(
            '{0} энэ ажлын машинуудыг цаашид харахгүй. Суурилуулсан төхөөрөмжүүд хэвээр ажиллана. Буцаах боломжгүй, шинэ ажил үүсгэнэ.',
            open.job.installer_name,
          )}
          action={t('Ажлыг цуцлах')}
          run={() => cancelJob(open.job.id)}
          onDone={() => {
            done(t('Ажлыг цуцаллаа'));
          }}
          onClose={close}
          onError={handle}
        />
      )}
    </section>
  );
}

function JobRow({ job: j, now, onOpen }: { job: Job; now: Date; onOpen: (o: Open) => void }) {
  const status = jobStatus(j, (iso) => whenText(iso, now));
  const units = jobUnits(j);
  const closed = j.status === 'done' || j.status === 'cancelled';
  const act = (what: 'result' | 'renew' | 'extend' | 'cancel', label: string) => (
    <button
      type="button"
      className={`nm-btn nm-btn--ghost nm-btn--sm${what === 'cancel' ? ' uf-table__del' : ''}`}
      aria-label={`${label}: ${j.installer_name}`}
      onClick={() => {
        onOpen({ what, job: j });
      }}
    >
      {label}
    </button>
  );
  return (
    <tr className={closed ? 'is-off' : undefined}>
      <td>
        <span className="nm-strong">{j.installer_name}</span>
        <span className="nm-muted ar-table__text nm-num">{j.installer_phone}</span>
        {j.by_support && <span className="nm-muted ar-table__text">{t('Nomada үүсгэсэн')}</span>}
      </td>
      <td title={j.units.map((u) => u.name).join(', ')}>
        {units.names}
        {units.extra && <span className="nm-muted ar-table__text">{units.extra}</span>}
        {j.note && <span className="nm-muted ar-table__text">{j.note}</span>}
      </td>
      <td>
        {status.bad ? <span className="wh-bad">{status.title}</span> : status.title}
        <span className="nm-muted ar-table__text nm-num">{status.detail}</span>
      </td>
      <td className="is-num uf-table__actions">
        {hasResult(j) && act('result', t('Дүн'))}
        {!closed && (
          <>
            {j.status !== 'expired' && act('renew', j.status === 'accepted' ? t('PIN шинэчлэх') : t('Шинэ холбоос'))}
            {act('extend', t('Хугацаа#сунгах'))}
            {act('cancel', t('Цуцлах#үйлдэл'))}
          </>
        )}
      </td>
    </tr>
  );
}

function CreateDialog({
  onClose,
  onCreated,
  onError,
}: {
  onClose: () => void;
  onCreated: (job: Job, invite: Invite) => void;
  onError: OnError;
}) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [unitIds, setUnitIds] = useState<string[]>([]);
  const [limit, setLimit] = useState('0');
  const [today] = useState(() => new Date());
  const [day, setDay] = useState(() => dayFrom(today, 7));
  const [note, setNote] = useState('');
  const [units, setUnits] = useState<BriefUnit[] | null>(null);
  const [groups, setGroups] = useState<{ list: GroupNode[]; required: boolean } | null>(null);
  const [group, setGroup] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([listBriefUnits(), listGroups(), loadDriverAccess()]).then(
      ([u, g, access]) => {
        if (cancelled) return;
        setUnits(u);
        setGroups({ list: buildTree(g), required: access.groupRequired });
      },
      (err: unknown) => {
        if (!cancelled) setError(onError(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [onError]);
  const options = useMemo(
    () => units && units.map((u) => ({ id: u.id, name: u.name, ...(u.plate_number ? { note: u.plate_number } : {}) })),
    [units],
  );

  const submit = () => {
    const extra = Number(limit);
    if (unitIds.length === 0 && extra === 0) {
      setError(t('Машин сонгох эсвэл шинэ машины тоо оруулна уу'));
      return;
    }
    if (extra > 0 && groups?.required && !group) {
      setError(t('Шинэ машин орох бүлгийг сонгоно уу'));
      return;
    }
    setBusy(true);
    setError(null);
    createJob({
      installer_name: name.trim(),
      installer_phone: phone.trim(),
      unit_ids: unitIds,
      new_unit_limit: extra,
      new_unit_group_id: extra > 0 && group ? group : null,
      note: note.trim() || null,
      expires_on: day,
    }).then(
      (r) => {
        onCreated(r.job, r.invite);
      },
      (err: unknown) => {
        setError(onError(err));
        setBusy(false);
      },
    );
  };

  return (
    <Dialog title={t('Суурилуулалтын ажил')} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="nm-dialog__body uf-dialog__fields ak-form">
          <div className="in-pair">
            <Field label={t('Суурилуулагчийн нэр')}>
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
            <Field label={t('Утас')} hint={t('Энэ дугаараар нэвтэрнэ')}>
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
          <PickList
            label={t('Машин#олон')}
            options={options}
            value={unitIds}
            max={MAX_JOB_UNITS}
            empty={t('Бүртгэлтэй машин алга. Доор шинэ машины тоог өгнө үү')}
            onChange={setUnitIds}
          />
          <div className="in-pair">
            <Field label={t('Шинэ машин')} hint={t('Бүртгэлгүй машиныг аппаас нэмэх дээд тоо')}>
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
          {Number(limit) > 0 && groups && groups.list.length > 0 && (
            <Field label={t('Шинэ машин орох бүлэг')} optional={!groups.required}>
              {(id) => (
                <select
                  id={id}
                  className="nm-input"
                  value={group}
                  onChange={(e) => {
                    setGroup(e.target.value);
                  }}
                >
                  <option value="">{groups.required ? t('Сонгоно уу') : t('Бүлэггүй')}</option>
                  {groups.list.map((n) => (
                    <option key={n.group.id} value={n.group.id}>
                      {'\u00a0\u00a0'.repeat(n.depth)}
                      {n.group.name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          )}
          <Field label={t('Заавар')} optional>
            {(id) => (
              <textarea
                id={id}
                className="nm-input ak-ips"
                rows={2}
                maxLength={1000}
                placeholder={t('Хаана, хэзээ очих, хэнтэй холбогдох')}
                value={note}
                onChange={(e) => {
                  setNote(e.target.value);
                }}
              />
            )}
          </Field>
        </div>
        {error && (
          <p className="uf-dialog__error ak-error" role="alert">
            {error}
          </p>
        )}
        <Footer busy={busy} action={t('Үүсгэж, холбоос авах')} onClose={onClose} />
      </form>
    </Dialog>
  );
}

function DayField({ day, today, onChange }: { day: string; today: Date; onChange: (d: string) => void }) {
  return (
    <Field label={t('Дуусах өдөр')} hint={t('Энэ өдрийг дуустал. {0} хоног хүртэл', String(MAX_DAYS))}>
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

function Footer({ busy, action, onClose }: { busy: boolean; action: string; onClose: () => void }) {
  return (
    <div className="nm-dialog__footer">
      <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
        {t('Болих')}
      </button>
      <button type="submit" className="nm-btn nm-btn--primary" disabled={busy}>
        {busy ? t('Түр хүлээнэ үү…') : action}
      </button>
    </div>
  );
}

function ExtendDialog({
  job,
  onClose,
  onDone,
  onError,
}: {
  job: Job;
  onClose: () => void;
  onDone: (j: Job) => void;
  onError: OnError;
}) {
  const [today] = useState(() => new Date());
  const [day, setDay] = useState(() => (job.status === 'expired' ? dayFrom(today, 7) : job.expires_on));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog title={t('Ажлын хугацаа')} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          extendJob(job.id, day).then(onDone, (err: unknown) => {
            setError(onError(err));
            setBusy(false);
          });
        }}
      >
        <div className="nm-dialog__body uf-dialog__fields">
          <DayField day={day} today={today} onChange={setDay} />
          {error && (
            <p className="uf-dialog__error" role="alert">
              {error}
            </p>
          )}
        </div>
        <Footer busy={busy} action={t('Хадгалах')} onClose={onClose} />
      </form>
    </Dialog>
  );
}

function RenewDialog({
  job,
  onClose,
  onDone,
  onError,
}: {
  job: Job;
  onClose: () => void;
  onDone: (invite: Invite) => void;
  onError: OnError;
}) {
  // Ажлаа хүлээж авсан хүнд холбоос зөвхөн PIN-ээ мартсан үед хэрэгтэй.
  const forced = job.status === 'accepted';
  const [reset, setReset] = useState(forced);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog title={forced ? t('PIN шинэчлэх холбоос') : t('Шинэ холбоос')} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          newInvite(job.id, reset).then(onDone, (err: unknown) => {
            setError(onError(err));
            setBusy(false);
          });
        }}
      >
        <div className="nm-dialog__body uf-dialog__fields">
          {!forced && (
            <>
              <p className="nm-muted">{t('Өмнөх холбоос хүчингүй болно.')}</p>
              <label className="wh-check">
                <input
                  type="checkbox"
                  className="nm-check"
                  checked={reset}
                  onChange={(e) => {
                    setReset(e.target.checked);
                  }}
                />
                {t('PIN-ээ мартсан')}
              </label>
            </>
          )}
          {reset && (
            <p>
              {t(
                '{0} холбоосоор шинэ PIN тавимагц хуучин PIN, нэвтрэлт нь хаагдана. Өөр байгууллагын ажилтай бол тэднээс шинэ холбоос авах хэрэгтэй болно. Утас нь өөрийнх нь эсэхийг эхлээд лавлаарай.',
                job.installer_name,
              )}
            </p>
          )}
          {error && (
            <p className="uf-dialog__error" role="alert">
              {error}
            </p>
          )}
        </div>
        <Footer busy={busy} action={t('Холбоос гаргах')} onClose={onClose} />
      </form>
    </Dialog>
  );
}

function LinkDialog({
  name,
  phone,
  invite,
  onClose,
}: {
  name: string;
  phone: string;
  invite: Invite;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const url = installUrl(window.location.origin, invite.token);
  return (
    <Dialog title={t('Холбоос бэлэн')} onClose={onClose}>
      <div className="nm-dialog__body drv-invite">
        <Qr text={url} />
        <ol>
          <li>{t('{0} утасныхаа камераар уншуулна. Хажууд тань байхгүй бол холбоосыг хуулж илгээнэ үү.', name)}</li>
          <li>{t('Анх удаа бол 6 оронтой PIN тавина, бүртгэлтэй бол өөрийн PIN-ээр нэвтэрнэ.')}</li>
          <li>{rich(t('Нэвтрэх нэр нь {0}.'), <b className="nm-num">{phone}</b>)}</li>
        </ol>
        <p className="nm-muted">
          {t(
            '{0} хүртэл, нэг удаа ажиллана. Цонхыг хаасны дараа дахин харуулахгүй.',
            whenText(invite.expires_at, new Date()),
          )}
        </p>
        {copied === false && (
          <p className="uf-dialog__error" role="alert">
            {t('Хуулж чадсангүй. Холбоосыг сонгож хуулна уу:')} <span className="in-url">{url}</span>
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
          {copied ? t('Хуулагдлаа') : t('Холбоос хуулах')}
        </button>
        <button type="button" className="nm-btn nm-btn--primary" onClick={onClose}>
          {t('Болсон')}
        </button>
      </div>
    </Dialog>
  );
}
