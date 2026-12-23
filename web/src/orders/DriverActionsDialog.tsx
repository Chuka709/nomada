'use client';
/* eslint-disable @next/next/no-img-element -- зураг session cookie-той proxy-гоор ирдэг */
// Сүлжээгүй хийсэн хүргэлт захиалгын одоогийн төлөвтэй зөрсөн (ADR-0022 §5): диспетчер хүлээн авах, эсвэл хэрэгсэхгүй.
import { useState } from 'react';
import { Dialog } from '@/ui/dialogs';
import { PhotoViewer } from '@/ui/PhotoViewer';
import { stamp } from './order-time';
import {
  type DriverAction,
  type FailReason,
  orderFileUrl,
  REASON_LABEL,
  resolveDriverAction,
  STATUS_LABEL,
} from './orders-api';

/** Яагаад автоматаар хэрэгжээгүй. */
export function conflictText(a: DriverAction, tz: string): string {
  const { status, status_at: at } = a.order;
  if (a.problem === 'not_assigned') return 'Тухайн үед энэ маршрутын машин жолоочид оноогдоогүй байсан.';
  if (a.problem === 'too_old') return '30 хоногоос өмнөх тэмдэглэл.';
  if (a.problem === 'proof_exists') return 'Захиалга аль хэдийн хүргэгдсэн, баталгаатай.';
  return `Захиалга ${stamp(at, tz)}-д «${STATUS_LABEL[status]}» болсон.`;
}
export const claimText = (a: DriverAction): string =>
  a.kind === 'deliver'
    ? 'Хүргэсэн'
    : `Хүргэж чадаагүй: ${REASON_LABEL[(a.reason ?? 'other') as FailReason].toLowerCase()}`;

export default function DriverActionsDialog({
  items,
  tz,
  onError,
  onChanged,
  onClose,
}: {
  items: readonly DriverAction[];
  tz: string;
  onError: (err: unknown) => string;
  onChanged: () => void;
  onClose: () => void;
}) {
  // Шийдсэнийг жагсаалт шинэчлэгдэхээс өмнө нууна.
  const [done, setDone] = useState<ReadonlySet<string>>(new Set());
  const left = items.filter((a) => !done.has(a.id));
  return (
    <Dialog title="Жолоочийн тэмдэглэл шалгах" wide onClose={onClose}>
      <div className="nm-dialog__body">
        {left.length === 0 ? (
          <p className="nm-muted" role="status">
            Бүгдийг шийдсэн.
          </p>
        ) : (
          <ul className="ord-reviews">
            {left.map((a) => (
              <Review
                key={a.id}
                action={a}
                tz={tz}
                onError={onError}
                onDone={() => {
                  setDone((d) => new Set(d).add(a.id));
                  onChanged();
                }}
              />
            ))}
          </ul>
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

function Review({
  action: a,
  tz,
  onError,
  onDone,
}: {
  action: DriverAction;
  tz: string;
  onError: (err: unknown) => string;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const images = [...a.photos, ...(a.signature ? [a.signature] : [])].map((id) => ({
    id,
    src: orderFileUrl(a.order.id, id),
  }));
  const index = images.findIndex((i) => i.id === viewing);
  const resolve = (r: 'applied' | 'dismissed') => {
    setBusy(true);
    setError(null);
    resolveDriverAction(a.id, r).then(onDone, (err: unknown) => {
      setError(onError(err));
      setBusy(false);
    });
  };
  return (
    <li className="ord-review">
      <div>
        <b className="nm-num">№ {a.order.number}</b> · {a.order.address}
      </div>
      <dl>
        <dt>{a.driver?.name ?? 'Жолооч'}</dt>
        <dd>
          <b>{claimText(a)}</b> <span className="nm-muted nm-num">{stamp(a.occurred_at, tz)}</span>
          {a.recipient && <div>Хүлээн авсан: {a.recipient}</div>}
          {a.note && <div className="nm-muted">{a.note}</div>}
        </dd>
        <dt>Зөрчил</dt>
        <dd>{conflictText(a, tz)}</dd>
      </dl>
      {images.length > 0 && (
        <ul className="photos__grid ord-review__photos">
          {images.map((i, n) => (
            <li key={i.id}>
              <button
                type="button"
                className={i.id === a.signature ? 'is-sign' : undefined}
                aria-label={i.id === a.signature ? 'Гарын үсэг томруулах' : `Зураг ${String(n + 1)} томруулах`}
                onClick={() => {
                  setViewing(i.id);
                }}
              >
                <img src={i.src} alt="" loading="lazy" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="nm-field__error" role="alert">
          {error}
        </p>
      )}
      <div className="ord-review__actions">
        <button
          type="button"
          className="nm-btn nm-btn--secondary nm-btn--sm"
          disabled={busy}
          onClick={() => {
            resolve('dismissed');
          }}
        >
          Хэрэгсэхгүй
        </button>
        <button
          type="button"
          className="nm-btn nm-btn--primary nm-btn--sm"
          disabled={busy}
          onClick={() => {
            resolve('applied');
          }}
        >
          {a.kind === 'deliver' ? 'Хүргэснээр бүртгэх' : 'Амжилтгүйгээр бүртгэх'}
        </button>
      </div>
      {index >= 0 && (
        <PhotoViewer
          photos={images}
          index={index}
          name={`№ ${String(a.order.number)} · Жолоочийн баталгаа`}
          onShow={setViewing}
          onClose={() => {
            setViewing(null);
          }}
        />
      )}
    </li>
  );
}
