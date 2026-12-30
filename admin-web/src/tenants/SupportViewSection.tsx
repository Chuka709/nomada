'use client';
// Хэрэглэгчээр нэвтэрч харах (ADR-0030): хэрэглэгч, шалтгаан → нэг удаагийн холбоос. Зөвхөн унших эрхийг API мөрдүүлнэ.
import { useCallback, useState } from 'react';
import { useLoad } from '@/lib/use-load';
import { Dialog } from '@/ui/dialogs';
import { Field } from '@/ui/fields';
import { FormDialog } from '@/ui/FormDialog';
import { Problem } from '@/ui/Problem';
import { Section } from '@/ui/Section';
import { createSupportView, listViewUsers } from './tenants-api';

export function SupportViewSection({ tenant, onChanged }: { tenant: string; onChanged: (notice: string) => void }) {
  const load = useCallback(() => listViewUsers(tenant), [tenant]);
  const { data, error, reload } = useLoad(load);
  const [open, setOpen] = useState(false);
  const [user, setUser] = useState('');
  const [reason, setReason] = useState('');
  const [url, setUrl] = useState<string | null>(null);
  return (
    <Section
      title="Хэрэглэгчээр харах"
      action={
        <button
          type="button"
          className="nm-btn nm-btn--secondary nm-btn--sm"
          disabled={!data?.length}
          onClick={() => {
            setUser(data?.[0]?.id ?? '');
            setReason('');
            setOpen(true);
          }}
        >
          Нээх
        </button>
      }
    >
      {error && <Problem text={error} onRetry={reload} />}
      <p className="nm-muted">
        {data?.length === 0
          ? 'Идэвхтэй хэрэглэгч алга.'
          : 'Сонгосон хүний дэлгэцийг 1 цаг хүртэл харна. Засах, файл татах, чат унших боломжгүй.'}
      </p>
      {open && data && (
        <FormDialog
          title="Хэрэглэгчээр харах"
          action="Холбоос авах"
          onClose={() => {
            setOpen(false);
          }}
          submit={async () => {
            const r = await createSupportView(tenant, user, reason);
            setOpen(false);
            setUrl(r.url);
          }}
        >
          <Field label="Хэрэглэгч">
            {(id) => (
              <select
                id={id}
                className="nm-select"
                value={user}
                onChange={(e) => {
                  setUser(e.target.value);
                }}
              >
                {data.map((u) => (
                  <option key={u.id} value={u.id}>
                    {[u.name, u.role, u.email].filter(Boolean).join(', ')}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Шалтгаан" hint="Таны нэр, энэ бичвэрийг байгууллага бүртгэлээсээ харна">
            {(id) => (
              <input
                id={id}
                className="nm-input"
                required
                minLength={3}
                maxLength={1000}
                autoComplete="off"
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                }}
              />
            )}
          </Field>
        </FormDialog>
      )}
      {url && (
        <Dialog
          title="Холбоос бэлэн"
          onClose={() => {
            setUrl(null);
          }}
        >
          <div className="nm-dialog__body">
            <p>
              2 минутын дотор нэг удаа нээгдэнэ. Энэ хөтчөөр харилцагчийн вэбэд нэвтэрсэн бол тэр нэвтрэлт солигдоно.
            </p>
          </div>
          <div className="nm-dialog__footer">
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              className="nm-btn nm-btn--primary"
              onClick={() => {
                setUrl(null);
                onChanged('Харах горимыг шинэ цонхонд нээлээ');
              }}
            >
              Шинэ цонхонд нээх
            </a>
          </div>
        </Dialog>
      )}
    </Section>
  );
}
