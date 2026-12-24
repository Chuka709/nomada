'use client';
// «Нэвтэрч чадахгүй байна» гэж залгахад: суурилуулагчийн сүүлийн нэвтрэлтүүд. Харилцагчид харагдахгүй.
import { useCallback, useState } from 'react';
import type { Job } from '@/installations/job-text';
import { useLoad } from '@/lib/use-load';
import { loginResult } from '@/logins/login-text';
import { Dialog } from '@/ui/dialogs';
import { Problem } from '@/ui/Problem';
import { whenText } from '@/ui/when';
import { listLogins } from './jobs-api';

export function LoginsDialog({ tenant, job, onClose }: { tenant: string; job: Job; onClose: () => void }) {
  const load = useCallback(() => listLogins(tenant, job.id), [tenant, job.id]);
  const { data, error, reload } = useLoad(load);
  const [now] = useState(() => new Date());
  return (
    <Dialog title={`${job.installer_name}: нэвтрэлт`} onClose={onClose}>
      <div className="nm-dialog__body ad-form">
        <p className="nm-muted">
          <span className="nm-num">{job.installer_phone}</span> дугаарын сүүлийн 90 хоногийн нэвтрэлт. Бусад
          харилцагчийн ажилд нэвтэрсэн нь мөн орно, харилцагчид бүү дамжуул.
        </p>
        {error && <Problem text={error} onRetry={reload} />}
        {!data && !error && <p className="nm-muted">Ачаалж байна…</p>}
        {data?.length === 0 && <p>Нэвтрэх оролдлого алга. PIN-ээ хараахан тавиагүй байж магадгүй.</p>}
        {data && data.length > 0 && (
          <div className="ad-table">
            <table className="nm-table">
              <thead>
                <tr>
                  <th>Хэзээ</th>
                  <th>Үр дүн</th>
                  <th>IP</th>
                </tr>
              </thead>
              <tbody>
                {data.map((e) => (
                  <tr key={e.id}>
                    <td className="nm-num">{whenText(e.at, now)}</td>
                    <td className={e.failure === null ? undefined : 'ad-warn'}>{loginResult(e.failure, true)}</td>
                    <td className="nm-num">{e.ip}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div className="nm-dialog__footer">
        <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
          Хаах
        </button>
      </div>
    </Dialog>
  );
}
