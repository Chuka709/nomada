'use client';
import Link from 'next/link';
import { useCallback, useState } from 'react';
import { count } from '@/api-keys/usage';
import { useLoad } from '@/lib/use-load';
import { Problem } from '@/ui/Problem';
import { whenText } from '@/ui/when';
import { RangePicker } from './RangePicker';
import { usageOverview } from './usage-api';
import { heavyTenants, METRICS, perUnitDay, type SortKey, sortTenants } from './usage-text';

const COLUMNS: { key: SortKey; label: string }[] = [
  { key: 'messages', label: 'Мессеж' },
  { key: 'rate', label: 'Нэг машин өдөрт' },
  { key: 'reports', label: 'Тайлан' },
  { key: 'api', label: 'API хүсэлт' },
  { key: 'alerts', label: 'Мэдэгдэл' },
];

export function UsageView() {
  const [days, setDays] = useState<number>(30);
  const load = useCallback(() => usageOverview(days), [days]);
  const { data, error, reload } = useLoad(load);
  const [sort, setSort] = useState<SortKey>('messages');
  const heavy = heavyTenants(data?.items ?? []);

  return (
    <div className="ad-page">
      <nav className="nm-crumbs" aria-label="Зам">
        <Link href="/tenants">Харилцагч</Link>
      </nav>
      <header className="ad-head">
        <div>
          <h1>Хэрэглээ</h1>
          <p className="nm-muted">
            {data?.updated_at
              ? `Цаг тутам шинэчлэгдэнэ. Сүүлд ${whenText(data.updated_at, new Date())}`
              : 'Цаг тутам шинэчлэгдэнэ'}
          </p>
        </div>
        <RangePicker value={days} onChange={setDays} />
      </header>
      {error && <Problem text={error} onRetry={reload} />}
      {!data && !error && (
        <p className="nm-muted" role="status">
          Ачаалж байна…
        </p>
      )}
      {data && (
        <>
          <div className="ad-table">
            <table className="nm-table">
              <thead>
                <tr>
                  <th>Байгууллага</th>
                  {COLUMNS.map((c) => (
                    <th key={c.key} className="is-num" aria-sort={sort === c.key ? 'descending' : undefined}>
                      <button
                        type="button"
                        className="ad-sort"
                        onClick={() => {
                          setSort(c.key);
                        }}
                      >
                        {c.label}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sortTenants(data.items, sort).map((t) => (
                  <tr key={t.tenant_id}>
                    <td>
                      <Link href={`/tenants/${t.tenant_id}`} className="ad-link">
                        {t.name}
                      </Link>
                    </td>
                    {COLUMNS.map(({ key }) => {
                      const n = key === 'rate' ? perUnitDay(t) : (METRICS.find((m) => m.key === key)?.of(t) ?? 0);
                      return (
                        <td key={key} className={n ? 'is-num' : 'is-num nm-muted'}>
                          {key === 'rate' && heavy.has(t.tenant_id) && <span className="ad-warn">өндөр </span>}
                          {n === null ? '–' : count(n)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="nm-muted ad-note">
            Мессеж: төхөөрөмжөөс ирсэн багц, нэгд хэд хэдэн байршил байж болно. Мэдэгдэл: хүргэсэн и-мэйл, Telegram,
            push, webhook.
            {heavy.size > 0 &&
              ' «Өндөр»: нэг машинд ногдох мессеж нь байгууллагуудын голчоос 3 дахин их. Төхөөрөмжийн илгээх давтамжийг шалгана уу.'}
          </p>
        </>
      )}
    </div>
  );
}
