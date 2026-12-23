// Хуудас бүрийн эхэнд: нэвтрээгүй бол ажилтны realm руу. Эрхийг админ API шалгана, `Shell` цэсээ түүгээр харуулна.
import 'server-only';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { serverEnv, STAFF } from './env';
import { readSession } from './session';

export async function requireSession(to: string): Promise<{ email: string }> {
  const session = await readSession(serverEnv(), (await cookies()).get(STAFF.sessionCookie)?.value);
  if (!session) redirect(`/auth/login?to=${encodeURIComponent(to)}`);
  return { email: session.email || session.sub };
}
