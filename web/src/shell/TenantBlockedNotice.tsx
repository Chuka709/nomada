import type { TenantBlock } from '@/units/load-states';

const BLOCK_TEXT: Record<TenantBlock, { title: string; body: string }> = {
  soft_blocked: {
    title: 'Төлбөрийн хугацаа хэтэрсэн',
    body:
      'Үйлчилгээ түр хязгаарлагдлаа. Таны төхөөрөмжүүдийн өгөгдөл хадгалагдсаар байгаа тул төлбөр төлөгдсөний ' +
      'дараа бүх түүх харагдана. Нэхэмжлэлийн талаар Nomada-гийн санхүүгийн хэлтэст хандана уу.',
  },
  suspended: {
    title: 'Байгууллагын эрх түдгэлзсэн',
    body: 'Танай байгууллагын Nomada-д нэвтрэх эрх түр түдгэлзсэн байна. Nomada-гийн дэмжлэгт хандана уу.',
  },
};

/** Харилцагч блоклогдсон үед хуудасны агуулгын оронд (docs/07 төлбөрийн урсгал, API 402/403). */
export function TenantBlockedNotice({ block }: { block: TenantBlock }) {
  const t = BLOCK_TEXT[block];
  return (
    <div role="alert" className="blocked">
      <div className="blocked__card">
        <h1>{t.title}</h1>
        <p>{t.body}</p>
      </div>
    </div>
  );
}
