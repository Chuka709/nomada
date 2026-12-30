// Гарын үсэг: хуруу, үзэг. Цаас шиг цагаан дэвсгэртэй PNG (`web/src/orders/SignaturePad.tsx`-тэй ижил).
import { type PointerEvent, useEffect, useRef } from 'react';
import type { SignatureProps } from './signature';
import { t } from '@/i18n/t';

const W = 840;
const H = 360;

export function SignaturePad({ onChange }: SignatureProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const last = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const g = canvas.current?.getContext('2d');
    if (!g) return;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, W, H);
  }, []);
  const at = (e: PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
  };
  const blob = (): Promise<Blob> =>
    new Promise((done, fail) => {
      canvas.current?.toBlob((b) => {
        if (b) done(b);
        else fail(new Error('toBlob'));
      }, 'image/png');
    });
  const stop = () => {
    last.current = null;
  };
  return (
    <canvas
      ref={canvas}
      width={W}
      height={H}
      role="img"
      aria-label={t('Гарын үсэг зурах талбар')}
      // Зурах үед хуудас гүйлгэгдэхгүй.
      style={{ width: '100%', aspectRatio: `${W} / ${H}`, touchAction: 'none', borderRadius: 10, background: '#fff' }}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        last.current = at(e);
      }}
      onPointerMove={(e) => {
        const g = e.currentTarget.getContext('2d');
        const from = last.current;
        if (!g || !from || !e.isPrimary) return;
        const to = at(e);
        Object.assign(g, { strokeStyle: '#14213d', lineWidth: 7, lineCap: 'round', lineJoin: 'round' });
        g.beginPath();
        g.moveTo(from.x, from.y);
        g.lineTo(to.x, to.y);
        g.stroke();
        last.current = to;
        onChange(blob);
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
    />
  );
}
