import type { Metadata } from 'next';
import { requireSession } from '@/server/require-session';
import { DevicesView } from '@/devices/DevicesView';
import { Shell } from '@/shell/Shell';

export const metadata: Metadata = { title: 'Танигдаагүй төхөөрөмж' };
export const dynamic = 'force-dynamic';

export default async function DevicesPage() {
  const { email } = await requireSession('/devices');
  return (
    <Shell current="/devices" email={email} need="unknown_devices.view">
      <DevicesView />
    </Shell>
  );
}
