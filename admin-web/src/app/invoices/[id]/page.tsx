import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { InvoiceView } from '@/billing/InvoiceView';
import { requireSession } from '@/server/require-session';
import { Shell } from '@/shell/Shell';

export const metadata: Metadata = { title: 'Нэхэмжлэл' };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const { email } = await requireSession(`/invoices/${id}`);
  return (
    <Shell current="/invoices" email={email} need="billing.view">
      <InvoiceView key={id} id={id} />
    </Shell>
  );
}
