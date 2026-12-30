import type { Metadata } from 'next';
import { ModelsView } from '@/devices/ModelsView';
import { requireSession } from '@/server/require-session';
import { Shell } from '@/shell/Shell';

export const metadata: Metadata = { title: 'Загварын сан' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  const { email } = await requireSession('/devices/models');
  return (
    <Shell current="/devices" email={email} need="device_models.view">
      <ModelsView />
    </Shell>
  );
}
