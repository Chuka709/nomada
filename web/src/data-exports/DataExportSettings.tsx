'use client';

// Тохиргоо → Өгөгдлөө татах: байгууллагын бүх өгөгдлийг нэг ZIP болгож бэлдүүлээд татна. Гэрээ зогссон ч нээлттэй.
import { useCallback, useEffect, useState } from 'react';
import { GeofencesError } from '@/geofences/geofence-api';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { userZone } from '@/ui/zone';
import { ListState } from '@/users/ListState';
import {
  type DataExport,
  type Exports,
  fileUrl,
  listExports,
  requestExport,
  sizeText,
  whenIso,
  working,
} from './data-exports-api';

const POLL_MS = 5_000;

export default function DataExportSettings() {
  const { block, handle } = useSettingsErrors();
  const [list, setList] = useState<Exports | null>(null);
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    () =>
      listExports().then(
        (l) => {
          setList(l);
          setFailed(null);
        },
        (err: unknown) => {
          setFailed({ text: handle(err), forbidden: err instanceof GeofencesError && err.status === 403 });
        },
      ),
    [handle],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const pending = list?.data.some(working) ?? false;
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => void load(), POLL_MS);
    return () => {
      clearInterval(t);
    };
  }, [pending, load]);

  const request = async () => {
    setBusy(true);
    setError(null);
    try {
      await requestExport();
    } catch (err) {
      setError(handle(err));
    }
    await load();
    setBusy(false);
  };

  const latest = list?.data[0];
  return (
    <section className="settings-main nt" aria-labelledby="de-title">
      <header className="settings-main__head">
        <div>
          <h1 id="de-title">Өгөгдлөө татах</h1>
          <p className="nm-muted">Байгууллагын бүх өгөгдлийг нэг ZIP файлаар авна.</p>
        </div>
      </header>
      {(block !== null || !list) && (
        <ListState
          block={block}
          loading={failed === null}
          failed={failed}
          forbidden="Өгөгдлийг зөвхөн байгууллагын эзэн татна"
          retry={() => void load()}
        />
      )}
      {!block && list && (
        <>
          {failed && (
            <p className="settings-main__notice is-bad" role="alert">
              {failed.text}
            </p>
          )}
          {list.delete_after && (
            <p className="settings-main__notice is-bad">
              Гэрээ зогссон. {whenIso(list.delete_after, userZone()).slice(0, 10)}-наас хойш бүх өгөгдөл бүрмөсөн устна.
              Түүнээс өмнө татаж аваарай. Үргэлжлүүлэн ашиглах бол бидэнтэй холбогдоорой.
            </p>
          )}
          <div className="nt-card" aria-live="polite">
            {latest && latest.status !== 'expired' ? (
              <Latest e={latest} />
            ) : (
              <p>Бэлдэхэд машины тоо, түүхийн хэмжээнээс шалтгаалж хэдэн минутаас хэдэн цаг болно.</p>
            )}
            {!pending && (
              <div>
                <button
                  type="button"
                  className={`nm-btn ${latest?.status === 'ready' ? 'nm-btn--secondary' : 'nm-btn--primary'}`}
                  disabled={busy}
                  onClick={() => void request()}
                >
                  {latest?.status === 'ready' ? 'Шинээр бэлдэх' : 'Өгөгдлөө бэлдүүлэх'}
                </button>
              </div>
            )}
            {error && (
              <p className="uf-dialog__error" role="alert">
                {error}
              </p>
            )}
          </div>
          <div className="nt-card">
            <h2>Багцад орох зүйл</h2>
            <ul className="de-contents">
              <li>Машин, төхөөрөмж, машины баримтын жагсаалт</li>
              <li>Жолооч, жолоочийн хуваарилалт</li>
              <li>Захиалга, маршрутын зогсоол, цэг</li>
              <li>Анхааруулга</li>
              <li>Геозон (KML: Google Earth-д нээгдэнэ)</li>
              <li>Машин бүрийн байршлын түүх, сараар</li>
            </ul>
            <p className="nm-muted">
              Хүснэгтүүд CSV тул Excel-д шууд нээгдэнэ. Зураг, хавсралт файл, чат, тайлан, нэхэмжлэл орохгүй. Татсан бүр
              үйлдлийн бүртгэлд үлдэнэ.
            </p>
          </div>
        </>
      )}
    </section>
  );
}

function Latest({ e }: { e: DataExport }) {
  if (working(e)) {
    return (
      <>
        <h2>Өгөгдлийг бэлдэж байна</h2>
        <progress
          className="de-progress"
          max={Math.max(e.units_total, 1)}
          value={e.units_done}
          aria-label="Бэлдсэн машин"
        />
        <p className="nm-muted">
          {e.units_total > 0 ? `${String(e.units_done)} / ${String(e.units_total)} машин. ` : ''}
          Энэ хуудсыг хааж болно, бэлдэлт үргэлжилнэ.
        </p>
      </>
    );
  }
  if (e.status === 'failed') return <p>Сүүлийн удаа бэлдэж чадсангүй. Дахин оролдоно уу.</p>;
  return (
    <div className="nt-row">
      <span>
        <h2>Багц бэлэн</h2>
        <span className="nm-muted nt-sub">
          {[
            e.bytes === null ? '' : sizeText(e.bytes),
            `${whenIso(e.created_at, userZone())}-ны байдлаар`,
            e.expires_at ? `${whenIso(e.expires_at, userZone())} хүртэл татна` : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </span>
      <a className="nm-btn nm-btn--primary" href={fileUrl(e.id)} download>
        ZIP татах
      </a>
    </div>
  );
}
