'use client';
import Link from 'next/link';
import { count } from '@/api-keys/usage';
import { useLoad } from '@/lib/use-load';
import { Problem } from '@/ui/Problem';
import { DeviceNav } from './DeviceNav';
import { listModels, SETUP_LABEL, setupState } from './models';

export function ModelsView() {
  const { data, error, reload } = useLoad(listModels);
  return (
    <div className="ad-page">
      <DeviceNav current="/devices/models" />
      <header className="ad-head">
        <div>
          <h1>Загварын сан</h1>
          <p className="nm-muted">Дэмждэг төхөөрөмж, холбох порт, тохируулах команд.</p>
        </div>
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
                  <th>Загвар</th>
                  <th>Протокол</th>
                  <th className="is-num">Порт</th>
                  <th className="is-num">Команд</th>
                  <th>Тохируулах заавар</th>
                  <th className="is-num">Ашиглаж байгаа</th>
                </tr>
              </thead>
              <tbody>
                {data.map((m) => (
                  <tr key={m.id}>
                    <td>
                      <Link className="ad-link" href={`/devices/models/${m.id}`}>
                        {m.vendor} {m.name}
                      </Link>
                      {m.status === 'deprecated' && <span className="nm-muted"> · хуучирсан</span>}
                    </td>
                    <td>{m.protocol}</td>
                    <td className="is-num">{m.port}</td>
                    <td className="is-num">{Object.keys(m.commands).length || '—'}</td>
                    <td className={setupState(m) === 'none' ? 'nm-muted' : undefined}>{SETUP_LABEL[setupState(m)]}</td>
                    <td className="is-num">{count(m.devices)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="nm-muted">
            «Шалгаагүй»: заавар нь нийтийн баримтаас, бодит төхөөрөмж дээр туршаагүй. Загвар сонгоогүй төхөөрөмж тоонд
            ороогүй.
          </p>
        </>
      )}
    </div>
  );
}
