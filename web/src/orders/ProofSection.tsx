'use client';
/* eslint-disable @next/next/no-img-element -- зураг session cookie-той proxy-гоор ирдэг */
// Хүргэлтийн баталгаа: хүчинтэй нь дээр, өмнөх хувилбарууд нь хураангуй.
import { rich } from '@/i18n/rich';
import { t } from '@/i18n/t';
import { useState } from 'react';
import { number } from '@/reports/report-format';
import { PhotoViewer } from '@/ui/PhotoViewer';
import { distance, distanceUnit, feetText, inMiles } from '@/ui/units';
import { stamp } from './order-time';
import { type OrderDetail, orderFileUrl, type Proof } from './orders-api';

/** «Цэгээс 1.2 км». 1 км-ээс бага бол метрээр. */
export function distanceText(m: number): string {
  if (m < 1000 && !inMiles()) return t('{0} м', number(m, 0));
  return feetText(m) ?? `${number(distance(m / 1000), m < 10_000 ? 1 : 0)} ${distanceUnit()}`;
}

export default function ProofSection({ order, tz, onEdit }: { order: OrderDetail; tz: string; onEdit: () => void }) {
  const now = order.proofs.find((p) => p.current);
  const older = order.proofs.filter((p) => !p.current);
  return (
    <section className="ord-sec">
      <div className="proof-head">
        <h3>{t('Хүргэлтийн баталгаа')}</h3>
        {order.status === 'delivered' && (
          <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" onClick={onEdit}>
            {now ? t('Засварлах') : t('Нэмэх')}
          </button>
        )}
      </div>
      {now ? (
        <ProofView order={order} proof={now} tz={tz} />
      ) : (
        <p className="nm-muted proof-none">
          {order.status === 'delivered' ? t('Хавсаргаагүй байна.') : t('Дахин нээсэн тул өмнөх баталгаа хүчингүй.')}
        </p>
      )}
      {older.length > 0 && (
        <details className="proof-old">
          <summary>{t('Өмнөх хувилбар ({0})', older.length)}</summary>
          {older.map((p) => (
            <ProofView key={p.id} order={order} proof={p} tz={tz} />
          ))}
        </details>
      )}
    </section>
  );
}

function ProofView({ order, proof, tz }: { order: OrderDetail; proof: Proof; tz: string }) {
  const [viewing, setViewing] = useState<string | null>(null);
  const images = [...proof.photos, ...(proof.signature ? [proof.signature] : [])].map((id) => ({
    id,
    src: orderFileUrl(order.id, id),
  }));
  const index = images.findIndex((x) => x.id === viewing);
  const who = proof.location?.source === 'unit' ? t('Машин') : t('Тэмдэглэсэн газар');
  return (
    <div className="proof">
      {proof.recipient && (
        <div>
          <span className="nm-muted">{t('Хүлээн авсан:')}</span> <span className="nm-strong">{proof.recipient}</span>
        </div>
      )}
      {images.length > 0 && (
        <ul className="photos__grid">
          {images.map((x, i) => {
            const label = x.id === proof.signature ? t('Гарын үсэг') : t('Зураг {0}', String(i + 1));
            return (
              <li key={x.id}>
                <button
                  type="button"
                  className={x.id === proof.signature ? 'is-sign' : undefined}
                  aria-label={t('{0}: томруулах', label)}
                  onClick={() => {
                    setViewing(x.id);
                  }}
                >
                  <img src={x.src} alt={label} loading="lazy" decoding="async" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {proof.note && <div className="ord-text">«{proof.note}»</div>}
      {proof.distance_m !== null &&
        (proof.far ? (
          <div className="proof-far">
            {rich(
              t('{0} хүргэх цэгээс {1} хол байсан'),
              who,
              <b className="nm-num">{distanceText(proof.distance_m)}</b>,
            )}
          </div>
        ) : (
          <div className="nm-muted">
            {rich(
              t('{0} хүргэх цэг дээр байсан ({1})'),
              who,
              <span className="nm-num">{distanceText(proof.distance_m)}</span>,
            )}
          </div>
        ))}
      {proof.reason && <div>{t('Зассан шалтгаан: {0}', proof.reason)}</div>}
      <small className="nm-muted nm-num">
        {t(
          'Хүргэсэн {0} · Бүртгэсэн {1}{2}',
          stamp(proof.delivered_at, tz),
          stamp(proof.recorded_at, tz),
          proof.actor && `, ${proof.actor}`,
        )}
      </small>
      {index >= 0 && (
        <PhotoViewer
          photos={images}
          index={index}
          name={t('№ {0} · Баталгаа', String(order.number))}
          onShow={setViewing}
          onClose={() => {
            setViewing(null);
          }}
        />
      )}
    </div>
  );
}
