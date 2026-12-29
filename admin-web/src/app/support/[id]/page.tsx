import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireSession } from '@/server/require-session';
import { Shell } from '@/shell/Shell';
import { TicketView } from '@/support/TicketView';

export const metadata: Metadata = { title: 'Дэмжлэгийн хүсэлт' };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const { email } = await requireSession(`/support/${id}`);
  return (
    <Shell current="/support" email={email} need="support_tickets.manage">
      <TicketView id={id} />
    </Shell>
  );
}
