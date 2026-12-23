'use client';
// Нэг нэхэмжлэл: ноорогийг шалгаж гаргах, гарсны дараа төлбөр, залруулга, и-мэйл.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useState } from 'react';
import { errorText } from '@/lib/api';
import { useLoad } from '@/lib/use-load';
import { useCan } from '@/shell/staff';
import { FormDialog, ReasonField } from '@/ui/FormDialog';
import { Problem } from '@/ui/Problem';
import { Section } from '@/ui/Section';
import { orNull, TextField } from '@/ui/TextField';
import { whenText } from '@/ui/when';
import { InvoiceLines, InvoiceTag, PayTo } from './InvoiceSheet';
import { type FileFormat, invoiceTitle, METHOD_LABEL } from './invoice-text';
import {
  createInvoice,
  getInvoice,
  type InvoiceDetail,
  issueInvoice,
  refreshInvoice,
  resendInvoice,
  saveFile,
  setEbarimt,
  skipInvoice,
  stateOf,
  voidPayment,
} from './invoices-api';
import { LinesDialog } from './LinesDialog';
import { type Item, ITEM_LABEL, money } from './module-text';
import { PaymentDialog } from './PaymentDialog';

const MAIL_KIND: Record<string, string> = { issued: 'Нэхэмжлэл', due_soon: 'Сануулга', overdue: 'Хэтэрсэн сануулга' };
const MAIL_STATE: Record<string, string> = {
  pending: 'Илгээж байна',
  sent: 'Илгээсэн',
  failed: 'Илгээж чадсангүй',
  skipped: 'Илгээх шаардлагагүй болсон',
};
type Open = 'issue' | 'skip' | 'reopen' | 'lines' | 'pay' | 'correct' | 'ebarimt' | 'resend' | null;

export function InvoiceView({ id }: { id: string }) {
  const load = useCallback(() => getInvoice(id), [id]);
  const { data: d, error, reload } = useLoad(load);
  const can = useCan('billing.manage');
  const router = useRouter();
  const [open, setOpen] = useState<Open>(null);
  const [voiding, setVoiding] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [now] = useState(() => new Date());

  if (!d) {
    return error ? (
      <Problem text={error} onRetry={reload} />
    ) : (
      <p className="ad-page nm-muted" role="status">
        Ачаалж байна…
      </p>
    );
  }
  const close = () => {
    setOpen(null);
    setVoiding(null);
  };
  const done = (text: string) => {
    close();
    setProblem('');
    setNotice(text);
    reload();
  };
  /** Цонхгүй үйлдэл: дахин тооцох, файл татах. */
  const run = (job: () => Promise<void>, text: string) => {
    setBusy(true);
    setNotice('');
    setProblem('');
    job()
      .then(
        () => {
          if (text) done(text);
        },
        (err: unknown) => {
          setProblem(errorText(err));
        },
      )
      .finally(() => {
        setBusy(false);
      });
  };
  const button = (what: Exclude<Open, null>, label: string, tone: 'primary' | 'secondary' = 'secondary') => (
    <button
      type="button"
      className={`nm-btn nm-btn--sm nm-btn--${tone}`}
      onClick={() => {
        setNotice('');
        setProblem('');
        setOpen(what);
      }}
    >
      {label}
    </button>
  );
  const state = stateOf({ ...d, outstanding: d.balance.outstanding });
  const draft = d.status === 'draft';
  const issued = d.status === 'issued';
  const billable = issued && d.kind !== 'correction';
  const due = billable && d.balance.outstanding > 0;
  return (
    <div className="ad-page">
      <nav className="nm-crumbs" aria-label="Зам">
        <Link href="/invoices">Нэхэмжлэл</Link>
      </nav>
      <header className="ad-head">
        <div>
          <h1>
            {d.number ?? invoiceTitle(d)} <InvoiceTag state={state} />
          </h1>
          <p className="nm-muted">
            <Link href={`/tenants/${d.tenant_id}`} className="ad-link">
              {d.tenant_name}
            </Link>
            {d.number && `, ${invoiceTitle(d)}`}
            {d.corrects && (
              <>
                {', '}
                <Link href={`/invoices/${d.corrects.id}`} className="ad-link">
                  {d.corrects.number}
                </Link>
                -ийн залруулга
              </>
            )}
          </p>
        </div>
        <div className="ad-head__actions ad-head__actions--wrap">
          {(['pdf', 'xlsx'] as const).map((f: FileFormat) => (
            <button
              key={f}
              type="button"
              className="nm-btn nm-btn--ghost nm-btn--sm"
              disabled={busy}
              onClick={() => {
                run(() => saveFile(d, f), '');
              }}
            >
              {f === 'pdf' ? 'PDF' : 'Excel'}
            </button>
          ))}
          {can && draft && button('skip', d.kind === 'monthly' ? 'Энэ сард алгасах' : 'Болих')}
          {can && draft && button('issue', 'Гаргах', 'primary')}
          {can && d.status === 'skipped' && button('reopen', 'Ноорог руу буцаах')}
          {can && billable && button('correct', 'Залруулах')}
          {can && issued && button('resend', 'Дахин илгээх')}
          {can && due && button('pay', 'Төлбөр бүртгэх', 'primary')}
        </div>
      </header>
      <p className="ad-notice" role="status" aria-live="polite">
        {notice}
      </p>
      {(problem || error) && (
        <p className="ad-late" role="alert">
          {problem || error}
        </p>
      )}
      {d.unpriced.length > 0 && (
        <p className="ad-effect">
          Үнэ тогтоогоогүй тул ороогүй: {d.unpriced.map((i) => ITEM_LABEL[i as Item]).join(', ')}.{' '}
          <Link href="/prices" className="ad-link">
            Үнэ тогтоох
          </Link>
        </p>
      )}
      {draft && !d.seller && (
        <p className="ad-effect">
          Нэхэмжлэгчийн мэдээлэл алга.{' '}
          <Link href="/invoices" className="ad-link">
            Нэхэмжлэлийн хуудсанд оруулна
          </Link>
        </p>
      )}
      {billable && !due && d.tenant_status === 'soft_blocked' && (
        <p className="ad-effect">
          Төлбөр төлөгдсөн ч харилцагчийн эрх хязгаартай хэвээр.{' '}
          <Link href={`/tenants/${d.tenant_id}`} className="ad-link">
            Төлөв солих
          </Link>
        </p>
      )}
      <Section
        title="Үйлчилгээ"
        action={
          can &&
          draft && (
            <span className="ad-head__actions">
              {d.kind === 'monthly' && (
                <button
                  type="button"
                  className="nm-btn nm-btn--ghost nm-btn--sm"
                  disabled={busy}
                  onClick={() => {
                    run(() => refreshInvoice(d.id), 'Дахин тооцлоо');
                  }}
                >
                  Дахин тооцох
                </button>
              )}
              {button('lines', 'Гар мөр')}
            </span>
          )
        }
      >
        {d.lines.length === 0 ? <p className="nm-muted">Мөр алга. «Гар мөр»-өөр нэмнэ.</p> : <InvoiceLines doc={d} />}
      </Section>
      <div className="ad-cols">
        <Section title="Төлөгч">
          <dl className="nm-dl">
            <dt>Нэр</dt>
            <dd>{d.buyer?.name}</dd>
            <dt>Регистр</dt>
            <dd>{d.buyer?.register_no ?? <span className="nm-muted">Оруулаагүй</span>}</dd>
            {d.buyer?.address && (
              <>
                <dt>Хаяг</dt>
                <dd>{d.buyer.address}</dd>
              </>
            )}
            {issued && (
              <>
                <dt>Огноо</dt>
                <dd>{d.issued_on}</dd>
              </>
            )}
            {billable && (
              <>
                <dt>Төлөх хугацаа</dt>
                <dd>{d.due_on}</dd>
              </>
            )}
          </dl>
          {issued && (
            <p className="ad-ebarimt">
              <span>И-баримт: {d.ebarimt_id ?? <span className="nm-muted">тэмдэглээгүй</span>}</span>
              {can && button('ebarimt', d.ebarimt_id ? 'Засах' : 'Тэмдэглэх')}
            </p>
          )}
        </Section>
        {billable && (
          <Section title="Төлбөр">
            <dl className="nm-dl">
              <dt>Нэхэмжилсэн</dt>
              <dd className="nm-num">{money(d.total)}</dd>
              {d.balance.corrections !== 0 && (
                <>
                  <dt>Залруулга</dt>
                  <dd className="nm-num">{money(d.balance.corrections)}</dd>
                </>
              )}
              <dt>Төлсөн</dt>
              <dd className="nm-num">{money(d.balance.paid)}</dd>
              <dt>{d.balance.outstanding < 0 ? 'Илүү төлсөн' : 'Үлдэгдэл'}</dt>
              <dd className="nm-num nm-strong">{money(Math.abs(d.balance.outstanding))}</dd>
            </dl>
            {d.payments.length > 0 && (
              <ul className="ad-pays">
                {d.payments.map((p) => (
                  <li key={p.id} className={p.voided ? 'is-void' : undefined}>
                    <span>
                      <span className="nm-num nm-strong">{money(p.amount)}</span>
                      <span className="nm-muted">
                        {p.paid_on}, {METHOD_LABEL[p.method] ?? p.method}
                        {p.reference && `, ${p.reference}`}. {p.staff_name}
                      </span>
                      {p.voided && <span className="nm-muted">Хүчингүй болгосон</span>}
                    </span>
                    {can && !p.voided && (
                      <button
                        type="button"
                        className="nm-btn nm-btn--ghost nm-btn--sm"
                        onClick={() => {
                          setNotice('');
                          setVoiding(p.id);
                        }}
                      >
                        Хүчингүй болгох
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {d.corrections.length > 0 && (
              <ul className="ad-pays">
                {d.corrections.map((c) => (
                  <li key={c.id}>
                    <span>
                      <Link href={`/invoices/${c.id}`} className="ad-link">
                        {c.number ?? 'Залруулгын ноорог'}
                      </Link>
                    </span>
                    <span className="nm-num">{money(c.total)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        )}
        {due && (
          <Section title="Төлөх данс">
            <PayTo doc={d} />
          </Section>
        )}
        {issued && (
          <Section title="И-мэйл">
            {d.mails.length === 0 ? (
              <p className="nm-muted">Төлбөр хариуцсан хэрэглэгч алга тул хэнд ч илгээгээгүй.</p>
            ) : (
              <ul className="ad-pays">
                {d.mails.map((m) => (
                  <li key={`${m.kind}|${m.email ?? ''}`}>
                    <span>
                      <span>{m.email}</span>
                      <span className="nm-muted">
                        {MAIL_KIND[m.kind] ?? m.kind}: {(MAIL_STATE[m.state] ?? m.state).toLowerCase()}
                        {m.sent_at && ` ${whenText(m.sent_at, now)}`}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        )}
      </div>
      {open === 'lines' && <LinesDialog invoice={d} onClose={close} onDone={done} />}
      {open === 'pay' && <PaymentDialog invoice={d} onClose={close} onDone={done} />}
      {open === 'issue' && (
        <ReasonDialog
          title="Нэхэмжлэл гаргах"
          action="Гаргах"
          initial="Шалгасан"
          onClose={close}
          run={async (reason) => {
            const n = await issueInvoice(d.id, d.total, reason);
            done(`${n} гарлаа. Төлбөр хариуцсан хэрэглэгчид и-мэйлээр илгээнэ`);
          }}
        >
          <p className="nm-strong">
            {d.tenant_name}: {money(d.total)}
          </p>
          <p className="nm-muted">Дугаар авч, харилцагчид харагдана. Гарсны дараа засагдахгүй, зөвхөн залруулна.</p>
          {!d.buyer?.register_no && <p className="ad-warn">Төлөгчийн регистр оруулаагүй байна</p>}
        </ReasonDialog>
      )}
      {open === 'skip' && (
        <ReasonDialog
          title={d.kind === 'monthly' ? 'Энэ сард нэхэмжлэхгүй' : 'Ноорогийг болих'}
          action={d.kind === 'monthly' ? 'Алгасах' : 'Болих'}
          danger
          onClose={close}
          run={async (reason) => {
            await skipInvoice(d.id, true, reason);
            done('Алгаслаа');
          }}
        >
          <p className="nm-muted">
            {d.kind === 'monthly'
              ? `${money(d.total)} дараагийн сард ч нэхэмжлэгдэхгүй. Андуурсан бол ноорог руу буцааж болно.`
              : 'Харилцагчид харагдахгүй. Ноорог руу буцааж болно.'}
          </p>
        </ReasonDialog>
      )}
      {open === 'reopen' && (
        <ReasonDialog
          title="Ноорог руу буцаах"
          action="Буцаах"
          onClose={close}
          run={async (reason) => {
            await skipInvoice(d.id, false, reason);
            done('Ноорог боллоо');
          }}
        />
      )}
      {open === 'correct' && (
        <ReasonDialog
          title={`${d.number ?? ''}-ийг залруулах`}
          action="Ноорог үүсгэх"
          onClose={close}
          run={async (reason) => {
            router.push(`/invoices/${await createInvoice(d.tenant_id, d.id, reason)}`);
          }}
        >
          <p className="nm-muted">
            Залруулгын ноорог үүснэ. Буцаах дүнг сөрөг тоотой мөрөөр нэмж гаргамагц энэ нэхэмжлэлийн үлдэгдэл
            өөрчлөгдөнө.
          </p>
        </ReasonDialog>
      )}
      {open === 'resend' && (
        <ReasonDialog
          title="И-мэйлээр дахин илгээх"
          action="Илгээх"
          onClose={close}
          run={async (reason) => {
            done(`${String(await resendInvoice(d.id, reason))} хүнд илгээж байна`);
          }}
        >
          <p className="nm-muted">Байгууллагын төлбөр хариуцсан бүх хэрэглэгчид PDF, Excel хавсралттай очно.</p>
        </ReasonDialog>
      )}
      {open === 'ebarimt' && <EbarimtDialog invoice={d} onClose={close} onDone={done} />}
      {voiding && (
        <ReasonDialog
          title="Төлбөрийг хүчингүй болгох"
          action="Хүчингүй болгох"
          danger
          onClose={close}
          run={async (reason) => {
            await voidPayment(voiding, reason);
            done('Төлбөрийг хүчингүй болголоо');
          }}
        >
          <p className="nm-muted">Нэхэмжлэлийн үлдэгдэл буцаж нэмэгдэнэ. Бичлэг түүхэнд үлдэнэ.</p>
        </ReasonDialog>
      )}
    </div>
  );
}

function ReasonDialog({
  title,
  action,
  danger = false,
  initial = '',
  run,
  onClose,
  children,
}: {
  title: string;
  action: string;
  danger?: boolean;
  initial?: string;
  run: (reason: string) => Promise<void>;
  onClose: () => void;
  children?: React.ReactNode;
}) {
  const [reason, setReason] = useState(initial);
  return (
    <FormDialog
      title={title}
      action={action}
      tone={danger ? 'danger' : 'primary'}
      onClose={onClose}
      submit={() => run(reason)}
    >
      {children}
      <ReasonField value={reason} onChange={setReason} />
    </FormDialog>
  );
}

function EbarimtDialog({
  invoice: d,
  onClose,
  onDone,
}: {
  invoice: InvoiceDetail;
  onClose: () => void;
  onDone: (text: string) => void;
}) {
  const [value, setValue] = useState(d.ebarimt_id ?? '');
  const [reason, setReason] = useState('И-баримт гаргасан');
  return (
    <FormDialog
      title="И-баримт"
      action="Хадгалах"
      onClose={onClose}
      submit={async () => {
        await setEbarimt(d.id, orNull(value), reason);
        onDone('И-баримтын дугаарыг хадгаллаа');
      }}
    >
      <TextField
        label="ДДТД"
        max={100}
        optional
        value={value}
        onChange={setValue}
        hint="И-баримтын системээс гаргасан дугаар. Хоосон бол арилна"
      />
      <ReasonField value={reason} onChange={setReason} />
    </FormDialog>
  );
}
