'use client';
import Link from 'next/link';
import { count } from '@/api-keys/usage';
import { useLoad } from '@/lib/use-load';
import { Problem } from '@/ui/Problem';
import { Section } from '@/ui/Section';
import { DeviceNav } from './DeviceNav';
import { commandLabel, type DeviceModel, listModels, setupState, sortedParams, sourceHost, stepLabel } from './models';

export function ModelView({ id }: { id: string }) {
  const { data, error, reload } = useLoad(listModels);
  const m = data?.find((x) => x.id === id);
  return (
    <div className="ad-page">
      <DeviceNav current="/devices/models" />
      {error && <Problem text={error} onRetry={reload} />}
      {!data && !error && (
        <p className="nm-muted" role="status">
          Ачаалж байна…
        </p>
      )}
      {data && !m && (
        <div className="nm-empty">
          <p>Ийм загвар алга</p>
          <Link href="/devices/models">Загварын сан</Link>
        </div>
      )}
      {m && <Detail m={m} />}
    </div>
  );
}

function Detail({ m }: { m: DeviceModel }) {
  const p = m.config_profile;
  const params = sortedParams(m.param_names);
  const commands = Object.entries(m.commands);
  return (
    <>
      <header className="ad-head">
        <div>
          <h1>
            {m.vendor} {m.name}
          </h1>
          <p className="nm-muted nm-num">
            {m.protocol}, порт {m.port}, {count(m.devices)} төхөөрөмж ашиглаж байгаа
            {m.status === 'deprecated' && '. Хуучирсан: шинээр суурилуулахгүй'}
          </p>
          <p className="nm-muted">
            Файлаар оруулахад бичих код: <span className="nm-mono">{m.id}</span>
          </p>
        </div>
      </header>
      <Section title="Тохируулах заавар">
        {setupState(m) === 'none' ? (
          <p className="nm-muted">Команд бүртгээгүй. Үйлдвэрлэгчийн програмаар серверийн хаяг, портыг тавина.</p>
        ) : (
          <>
            {!p.confirmed && (
              <p className="ad-warn">
                Нийтийн баримтаас авсан. Бодит төхөөрөмж дээр шалгаагүй тул эхлээд нэг дээр туршина.
              </p>
            )}
            <Pairs rows={p.steps.map((s) => [stepLabel(s.key), s.command])} head={['Алхам', 'SMS команд']} mono />
            <p className="nm-muted">
              {'{…}'} хаалттай хэсгийг суурилуулах үед бодит утгаар нөхнө.
              {p.leading_spaces ? ` Командын өмнө ${String(p.leading_spaces)} зай заавал байна.` : ''}
              {p.factory_password ? ` Үйлдвэрийн нууц үг: ${p.factory_password}.` : ''}
            </p>
            {p.settings.length > 0 && (
              <Pairs rows={p.settings.map((s) => [s.name, s.value])} head={['Програмын тохиргоо', 'Утга']} />
            )}
            {p.sources.length > 0 && (
              <p className="nm-muted">
                Эх сурвалж:{' '}
                {p.sources.map((url, i) => {
                  const host = sourceHost(url);
                  return (
                    <span key={url}>
                      {i > 0 && ', '}
                      {host ? (
                        <a className="ad-link" href={url} target="_blank" rel="noreferrer">
                          {host}
                        </a>
                      ) : (
                        url
                      )}
                    </span>
                  );
                })}
              </p>
            )}
          </>
        )}
      </Section>
      <Section title="Вэбээс илгээх команд">
        {commands.length === 0 ? (
          <p className="nm-muted">Энэ загварт команд илгээхгүй.</p>
        ) : (
          <Pairs
            rows={commands.map(([k, v]) => [commandLabel(k), v])}
            head={['Команд', 'Төхөөрөмжид очих текст']}
            mono
          />
        )}
      </Section>
      <Section title="Параметрийн нэр">
        {params.length === 0 ? (
          <p className="nm-muted">Нэр бүртгээгүй. Түүхий мессежид параметр дугаараараа харагдана.</p>
        ) : (
          <Pairs rows={params} head={['Дугаар', 'Нэр']} />
        )}
      </Section>
    </>
  );
}

function Pairs({ rows, head, mono }: { rows: [string, string][]; head: [string, string]; mono?: boolean }) {
  return (
    <div className="ad-table">
      <table className="nm-table ad-pairs">
        <thead>
          <tr>
            <th>{head[0]}</th>
            <th>{head[1]}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k}>
              <td>{k}</td>
              <td className={mono ? 'nm-mono' : undefined}>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
