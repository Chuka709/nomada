import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ModelView } from '@/devices/ModelView';
import { requireSession } from '@/server/require-session';
import { Shell } from '@/shell/Shell';

export const metadata: Metadata = { title: 'Төхөөрөмжийн загвар' };
export const dynamic = 'force-dynamic';

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (id.length > 64 || !SLUG.test(id)) notFound();
  const { email } = await requireSession(`/devices/models/${id}`);
  return (
    <Shell current="/devices" email={email} need="device_models.view">
      <ModelView id={id} />
    </Shell>
  );
}
