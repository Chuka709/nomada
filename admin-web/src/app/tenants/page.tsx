import type { Metadata } from 'next';
import { requireSession } from '@/server/require-session';
import { Shell } from '@/shell/Shell';
import { TenantsView } from '@/tenants/TenantsView';

export const metadata: Metadata = { title: 'Харилцагч' };
export const dynamic = 'force-dynamic';

export default async function TenantsPage() {
  const { email } = await requireSession('/tenants');
  return (
    <Shell current="/tenants" email={email} need="tenants.view">
      <TenantsView />
    </Shell>
  );
}
