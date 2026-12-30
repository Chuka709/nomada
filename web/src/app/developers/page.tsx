import type { Metadata } from 'next';
import { DocsPage } from '@/api-docs/DocsPage';
import { ABOUT, Guide } from '@/api-docs/Guide';
import { requestSay, sayer } from '@/api-docs/text';
import { requestLanguage } from '@/i18n/server';
import { serverEnv } from '@/server/env';

export const dynamic = 'force-dynamic';
export async function generateMetadata(): Promise<Metadata> {
  const say = await requestSay();
  return { title: 'Nomada API', description: say(ABOUT) };
}

export default async function DevelopersPage() {
  const lang = await requestLanguage();
  const say = sayer(lang);
  return (
    <DocsPage say={say} lang={lang} current="/developers">
      <Guide base={serverEnv().API_PUBLIC_URL} say={say} />
    </DocsPage>
  );
}
