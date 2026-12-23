import { requireSession } from '@/server/require-session';
import { Home } from '@/shell/Home';
import { Shell } from '@/shell/Shell';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const { email } = await requireSession('/');
  return (
    <Shell current="/" email={email}>
      <Home />
    </Shell>
  );
}
