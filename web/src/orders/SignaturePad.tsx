'use client';
// Гарын үсэг зурах талбар: хулгана, хуруу, үзэг. Цаас шиг цагаан дэвсгэртэй, PNG болж хадгалагдана.
import { t } from '@/i18n/t';
import { type PointerEvent, useEffect, useRef } from 'react';

const W = 840;
const H = 300;

export function SignaturePad({ onChange }: { onChange: (get: (() => Promise<Blob>) | null) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const last = useRef<{ x: number; y: number } | null>(null);
  const paint = (): CanvasRenderingContext2D | null => canvas.current?.getContext('2d') ?? null;
  const clear = () => {
    const g = paint();
    if (!g) return;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, W, H);
  };
  useEffect(clear, []);
  const at = (e: PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
  };
  const line = (to: { x: number; y: number }) => {
    const g = paint();
    const from = last.current;
    if (!g || !from) return;
    Object.assign(g, { strokeStyle: '#14213d', lineWidth: 7, lineCap: 'round', lineJoin: 'round' });
    g.beginPath();
    g.moveTo(from.x, from.y);
    g.lineTo(to.x, to.y);
    g.stroke();
    last.current = to;
  };
  const blob = (): Promise<Blob> =>
    new Promise((done, fail) => {
      canvas.current?.toBlob((b) => {
        if (b) done(b);
        else fail(new Error(t('гарын үсгийг зураг болгож чадсангүй')));
      }, 'image/png');
    });
  return (
    <div className="sign">
      <canvas
        ref={canvas}
        width={W}
        height={H}
        className="sign__pad"
        role="img"
        aria-label={t('Гарын үсэг зурах талбар')}
        onPointerDown={(e) => {
          // Хоёр дахь хуруу, алганы хүрэлт зураас татахгүй.
          if (e.button !== 0 || !e.isPrimary) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          last.current = at(e);
        }}
        onPointerMove={(e) => {
          if (!last.current || !e.isPrimary) return;
          line(at(e));
          onChange(blob);
        }}
        onPointerUp={() => {
          last.current = null;
        }}
        onPointerCancel={() => {
          last.current = null;
        }}
      />
      <button
        type="button"
        className="nm-btn nm-btn--ghost nm-btn--sm sign__clear"
        onClick={() => {
          clear();
          onChange(null);
        }}
      >
        {t('Арилгах')}
      </button>
    </div>
  );
}
