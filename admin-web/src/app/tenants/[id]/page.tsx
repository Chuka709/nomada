import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { serverEnv } from '@/server/env';
import { requireSession } from '@/server/require-session';
import { Shell } from '@/shell/Shell';
import { TenantView } from '@/tenants/TenantView';

export const metadata: Metadata = { title: 'Харилцагч' };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export default async function TenantPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const { email } = await requireSession(`/tenants/${id}`);
  return (
    <Shell current="/tenants" email={email} need="tenants.view">
      <TenantView id={id} customerWeb={serverEnv().CUSTOMER_WEB_URL} />
    </Shell>
  );
}
