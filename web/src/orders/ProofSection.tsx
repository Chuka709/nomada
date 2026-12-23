'use client';
/* eslint-disable @next/next/no-img-element -- зураг session cookie-той proxy-гоор ирдэг */
// Хүргэлтийн баталгаа: хүчинтэй нь дээр, өмнөх хувилбарууд нь хураангуй.
import { useState } from 'react';
import { number } from '@/reports/report-format';
import { PhotoViewer } from '@/ui/PhotoViewer';
import { stamp } from './order-time';
import { type OrderDetail, orderFileUrl, type Proof } from './orders-api';

/** «Цэгээс 1.2 км». 1 км-ээс бага бол метрээр. */
export const distanceText = (m: number): string =>
  m < 1000 ? `${number(m, 0)} м` : `${number(m / 1000, m < 10_000 ? 1 : 0)} км`;

export default function ProofSection({ order, tz, onEdit }: { order: OrderDetail; tz: string; onEdit: () => void }) {
  const now = order.proofs.find((p) => p.current);
  const older = order.proofs.filter((p) => !p.current);
  return (
    <section className="ord-sec">
      <div className="proof-head">
        <h3>Хүргэлтийн баталгаа</h3>
        {order.status === 'delivered' && (
          <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" onClick={onEdit}>
            {now ? 'Засварлах' : 'Нэмэх'}
          </button>
        )}
      </div>
      {now ? (
        <ProofView order={order} proof={now} tz={tz} />
      ) : (
        <p className="nm-muted proof-none">
          {order.status === 'delivered' ? 'Хавсаргаагүй байна.' : 'Дахин нээсэн тул өмнөх баталгаа хүчингүй.'}
        </p>
      )}
      {older.length > 0 && (
        <details className="proof-old">
          <summary>Өмнөх хувилбар ({older.length})</summary>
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
  const who = proof.location?.source === 'unit' ? 'Машин' : 'Тэмдэглэсэн газар';
  return (
    <div className="proof">
      {proof.recipient && (
        <div>
          <span className="nm-muted">Хүлээн авсан:</span> <span className="nm-strong">{proof.recipient}</span>
        </div>
      )}
      {images.length > 0 && (
        <ul className="photos__grid">
          {images.map((x, i) => {
            const label = x.id === proof.signature ? 'Гарын үсэг' : `Зураг ${String(i + 1)}`;
            return (
              <li key={x.id}>
                <button
                  type="button"
                  className={x.id === proof.signature ? 'is-sign' : undefined}
                  aria-label={`${label}: томруулах`}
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
            {who} хүргэх цэгээс <b className="nm-num">{distanceText(proof.distance_m)}</b> хол байсан
          </div>
        ) : (
          <div className="nm-muted">
            {who} хүргэх цэг дээр байсан (<span className="nm-num">{distanceText(proof.distance_m)}</span>)
          </div>
        ))}
      {proof.reason && <div>Зассан шалтгаан: {proof.reason}</div>}
      <small className="nm-muted nm-num">
        Хүргэсэн {stamp(proof.delivered_at, tz)} · Бүртгэсэн {stamp(proof.recorded_at, tz)}
        {proof.actor && `, ${proof.actor}`}
      </small>
      {index >= 0 && (
        <PhotoViewer
          photos={images}
          index={index}
          name={`№ ${String(order.number)} · Баталгаа`}
          onShow={setViewing}
          onClose={() => {
            setViewing(null);
          }}
        />
      )}
    </div>
  );
}
