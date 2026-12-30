'use client';
/* eslint-disable @next/next/no-img-element -- зураг session cookie-той proxy-гоор ирдэг */
// Сүлжээгүй хийсэн хүргэлт захиалгын одоогийн төлөвтэй зөрсөн (ADR-0022 §5): диспетчер хүлээн авах, эсвэл хэрэгсэхгүй.
import { t } from '@/i18n/t';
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
  if (a.problem === 'not_assigned') return t('Тухайн үед энэ маршрутын машин жолоочид оноогдоогүй байсан.');
  if (a.problem === 'too_old') return t('30 хоногоос өмнөх тэмдэглэл.');
  if (a.problem === 'proof_exists') return t('Захиалга аль хэдийн хүргэгдсэн, баталгаатай.');
  return t('Захиалга {0}-д «{1}» болсон.', stamp(at, tz), STATUS_LABEL[status]);
}
export const claimText = (a: DriverAction): string =>
  a.kind === 'deliver'
    ? t('Хүргэсэн')
    : t('Хүргэж чадаагүй: {0}', REASON_LABEL[(a.reason ?? 'other') as FailReason].toLowerCase());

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
    <Dialog title={t('Жолоочийн тэмдэглэл шалгах')} wide onClose={onClose}>
      <div className="nm-dialog__body">
        {left.length === 0 ? (
          <p className="nm-muted" role="status">
            {t('Бүгдийг шийдсэн.')}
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
          {t('Хаах')}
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
        <dt>{a.driver?.name ?? t('Жолооч#нэг')}</dt>
        <dd>
          <b>{claimText(a)}</b> <span className="nm-muted nm-num">{stamp(a.occurred_at, tz)}</span>
          {a.recipient && <div>{t('Хүлээн авсан: {0}', a.recipient)}</div>}
          {a.note && <div className="nm-muted">{a.note}</div>}
        </dd>
        <dt>{t('Зөрчил')}</dt>
        <dd>{conflictText(a, tz)}</dd>
      </dl>
      {images.length > 0 && (
        <ul className="photos__grid ord-review__photos">
          {images.map((i, n) => (
            <li key={i.id}>
              <button
                type="button"
                className={i.id === a.signature ? 'is-sign' : undefined}
                aria-label={i.id === a.signature ? t('Гарын үсэг томруулах') : t('Зураг {0} томруулах', String(n + 1))}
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
          {t('Хэрэгсэхгүй')}
        </button>
        <button
          type="button"
          className="nm-btn nm-btn--primary nm-btn--sm"
          disabled={busy}
          onClick={() => {
            resolve('applied');
          }}
        >
          {a.kind === 'deliver' ? t('Хүргэснээр бүртгэх') : t('Амжилтгүйгээр бүртгэх')}
        </button>
      </div>
      {index >= 0 && (
        <PhotoViewer
          photos={images}
          index={index}
          name={t('№ {0} · Жолоочийн баталгаа', String(a.order.number))}
          onShow={setViewing}
          onClose={() => {
            setViewing(null);
          }}
        />
      )}
    </li>
  );
}
