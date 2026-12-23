'use client';
/* eslint-disable @next/next/no-img-element -- зураг session cookie-той proxy-гоор ирдэг: next/image-ийн optimizer хэрэггүй */
// Суурилуулалтын дүн: менежер юу хийснийг зураг, шалгалттай нь нэг дор харна.
import { useCallback, useEffect, useState } from 'react';
import { whenText } from '@/alerts/alert-list';
import { Dialog } from '@/ui/dialogs';
import { PhotoViewer } from '@/ui/PhotoViewer';
import type { Job } from './jobs-api';
import {
  checkLines,
  eventText,
  type JobResult,
  loadResult,
  PHOTO_LABELS,
  photoUrl,
  type UnitResult,
  unitState,
} from './result-api';

export default function ResultDialog({
  job,
  onClose,
  onError,
}: {
  job: Job;
  onClose: () => void;
  onError: (err: unknown) => string;
}) {
  const [data, setData] = useState<JobResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const load = useCallback(
    () =>
      loadResult(job.id).then(
        (r) => {
          setData(r);
          setNow(new Date());
          setError(null);
        },
        (err: unknown) => {
          setError(onError(err));
        },
      ),
    [job.id, onError],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const photos = (data?.units ?? []).flatMap((u) =>
    u.photos.map((p) => ({ id: p.id, src: photoUrl(job.id, p.id), name: `${u.name} · ${PHOTO_LABELS[p.kind]}` })),
  );
  const index = photos.findIndex((p) => p.id === viewing);
  const note = data?.job.result_note;
  return (
    <Dialog title={`${job.installer_name} · Дүн`} wide onClose={onClose}>
      <div className="nm-dialog__body in-result">
        {error && (
          <div className="nm-empty" role="alert">
            <p>{error}</p>
            <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" onClick={() => void load()}>
              Дахин оролдох
            </button>
          </div>
        )}
        {!data && !error && <p className="nm-muted">Ачаалж байна…</p>}
        {data && (
          <>
            <p>
              <b className="nm-num">
                {data.job.finished_units}/{data.units.length}
              </b>{' '}
              машин дууссан
            </p>
            {note && <blockquote className="in-note">{note}</blockquote>}
            {data.units.length === 0 && <p className="nm-muted">Энэ ажилд машин алга.</p>}
            {data.units.map((u) => (
              <Unit key={u.id} job={job.id} unit={u} now={now} onView={setViewing} />
            ))}
            {data.events.length > 0 && (
              <details className="in-log">
                <summary>Үйлдлийн түүх ({data.events.length})</summary>
                <ol>
                  {data.events.map((e, i) => (
                    <li key={i}>
                      <time className="nm-muted nm-num" dateTime={e.at}>
                        {whenText(e.at, now)}
                      </time>
                      <span>
                        {e.unit && <b>{e.unit}: </b>}
                        {eventText(e)}
                      </span>
                    </li>
                  ))}
                </ol>
              </details>
            )}
          </>
        )}
      </div>
      <div className="nm-dialog__footer">
        <button type="button" className="nm-btn nm-btn--primary" onClick={onClose}>
          Хаах
        </button>
      </div>
      {index >= 0 && (
        <PhotoViewer
          photos={photos}
          index={index}
          name={photos[index]?.name ?? ''}
          onShow={setViewing}
          onClose={() => {
            setViewing(null);
          }}
        />
      )}
    </Dialog>
  );
}

function Unit({
  job,
  unit: u,
  now,
  onView,
}: {
  job: string;
  unit: UnitResult;
  now: Date;
  onView: (id: string) => void;
}) {
  const state = unitState(u);
  const d = u.device;
  return (
    <section className="in-unit" aria-label={u.name}>
      <header>
        <h3>
          {u.name}
          {u.added && <span className="nm-muted"> · шинээр бүртгэсэн</span>}
        </h3>
        <span className={state.warn ? 'in-warn' : u.finished_at ? undefined : 'nm-muted'}>
          {state.text}
          {u.finished_at && <span className="nm-muted nm-num"> · {whenText(u.finished_at, now)}</span>}
        </span>
      </header>
      {d && (
        <p>
          {d.model} · <span className="nm-num">{d.identifier}</span>
          {d.sim_phone && <span className="nm-num"> · SIM {d.sim_phone}</span>}
          {d.removed_at && <span className="nm-muted"> · дараа нь салгасан</span>}
          {d.replaced && (
            <span className="nm-muted ar-table__text">
              Өмнөх <span className="nm-num">{d.replaced}</span>-ийг салгасан
            </span>
          )}
        </p>
      )}
      {u.checks && (
        <dl className="in-checks">
          {checkLines(u.checks).map((c) => (
            <div key={c.title}>
              <dt>{c.title}</dt>
              <dd className={c.tone === 'open' ? 'in-warn' : c.tone === 'none' ? 'nm-muted' : undefined}>{c.text}</dd>
            </div>
          ))}
        </dl>
      )}
      {u.note && <blockquote className="in-note">{u.note}</blockquote>}
      {u.photos.length > 0 && (
        <ul className="photos__grid">
          {u.photos.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                aria-label={`${u.name}, ${PHOTO_LABELS[p.kind]}: томруулах`}
                onClick={() => {
                  onView(p.id);
                }}
              >
                <img src={photoUrl(job, p.id)} alt={PHOTO_LABELS[p.kind]} loading="lazy" decoding="async" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
