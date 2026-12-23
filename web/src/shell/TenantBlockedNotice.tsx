'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { TenantBlock } from '@/units/load-states';
import { myPermissions } from '@/users/users-api';

const BLOCK_TEXT: Record<TenantBlock, { title: string; body: string }> = {
  soft_blocked: {
    title: 'Төлбөрийн хугацаа хэтэрсэн',
    body:
      'Үйлчилгээ түр хязгаарлагдлаа. Таны төхөөрөмжүүдийн өгөгдөл хадгалагдсаар байгаа тул төлбөр төлөгдсөний ' +
      'дараа бүх түүх харагдана. Асуух зүйл байвал Nomada-гийн санхүүд хандана уу.',
  },
  suspended: {
    title: 'Байгууллагын эрх түдгэлзсэн',
    body: 'Танай байгууллагын Nomada-д нэвтрэх эрх түр түдгэлзсэн байна. Nomada-гийн дэмжлэгт хандана уу.',
  },
};

/** Харилцагч блоклогдсон үед хуудасны агуулгын оронд (docs/07 төлбөрийн урсгал, API 402/403). */
export function TenantBlockedNotice({ block }: { block: TenantBlock }) {
  const t = BLOCK_TEXT[block];
  const [invoices, setInvoices] = useState(false);
  useEffect(() => {
    if (block !== 'soft_blocked') return;
    myPermissions().then(
      (p) => {
        setInvoices(p.includes('billing.manage'));
      },
      () => undefined,
    );
  }, [block]);
  return (
    <div role="alert" className="blocked">
      <div className="blocked__card">
        <h1>{t.title}</h1>
        <p>{t.body}</p>
        {invoices && (
          <Link href="/settings/invoices" className="nm-btn nm-btn--primary blocked__link">
            Нэхэмжлэл харах
          </Link>
        )}
      </div>
    </div>
  );
}
