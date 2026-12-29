'use client';
// Харилцагчийн бүх өгөгдлийг эзэнд нь татуулах холбоос. Файлыг ажилтан өөрөө авч чадахгүй.
import { useCallback, useState } from 'react';
import { useLoad } from '@/lib/use-load';
import { FormDialog, ReasonField } from '@/ui/FormDialog';
import { Problem } from '@/ui/Problem';
import { Section } from '@/ui/Section';
import { whenText } from '@/ui/when';
import { exportText } from './tenant-text';
import { listDataExports, sendDataExport } from './tenants-api';

export function DataExportSection({ tenant, onChanged }: { tenant: string; onChanged: (notice: string) => void }) {
  const load = useCallback(() => listDataExports(tenant), [tenant]);
  const { data, error, reload } = useLoad(load);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [now] = useState(() => new Date());
  return (
    <Section
      title="Өгөгдөл татах"
      action={
        <button
          type="button"
          className="nm-btn nm-btn--secondary nm-btn--sm"
          onClick={() => {
            setReason('');
            setOpen(true);
          }}
        >
          Эзэнд холбоос илгээх
        </button>
      }
    >
      {error && <Problem text={error} onRetry={reload} />}
      {data?.length === 0 && (
        <p className="nm-muted">Эзэн нэвтэрч чадвал вэбийн Тохиргоо → Өгөгдлөө татах хэсгээс өөрөө авна.</p>
      )}
      {data && data.length > 0 && (
        <table className="nm-table">
          <thead>
            <tr>
              <th>Хүссэн</th>
              <th>Төлөв</th>
              <th>Холбоос</th>
              <th>Хүчинтэй</th>
            </tr>
          </thead>
          <tbody>
            {data.map((e) => {
              const t = exportText(e);
              return (
                <tr key={e.id}>
                  <td>
                    {whenText(e.created_at, now)}, {e.by_staff ? 'манай ажилтан' : 'эзэн'}
                  </td>
                  <td>{t.status}</td>
                  <td>{t.links || '—'}</td>
                  <td>{e.status === 'ready' && e.expires_at ? `${whenText(e.expires_at, now)} хүртэл` : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {open && (
        <FormDialog
          title="Өгөгдөл татах холбоос илгээх"
          action="Илгээх"
          onClose={() => {
            setOpen(false);
          }}
          submit={async () => {
            const r = await sendDataExport(tenant, reason);
            setOpen(false);
            reload();
            onChanged(
              r === 'sent' ? 'Холбоосыг эзэнд илгээлээ' : 'Өгөгдлийг бэлдэж байна. Бэлэн болмогц холбоос эзэнд очно',
            );
          }}
        >
          <p className="nm-muted">
            Идэвхтэй эзэн бүрийн бүртгэлтэй и-мэйлд очно. Холбоос нэвтрэлтгүй нээгддэг тул эзэн мөн эсэхийг эхлээд
            утсаар баталгаажуулаарай.
          </p>
          <ReasonField value={reason} onChange={setReason} />
        </FormDialog>
      )}
    </Section>
  );
}
