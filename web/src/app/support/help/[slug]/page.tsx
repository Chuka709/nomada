import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { ArticleView } from '@/help/ArticleView';
import { ARTICLES } from '@/help/articles';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import { TopBar } from '@/shell/TopBar';

export const dynamic = 'force-dynamic';

interface Props {
  params: Promise<{ slug: string }>;
}
const find = async (p: Props) => {
  const { slug } = await p.params;
  return ARTICLES.find((a) => a.slug === slug);
};
export async function generateMetadata(p: Props): Promise<Metadata> {
  return pageTitle((await find(p))?.title ?? t('Тусламж'))();
}

export default async function HelpArticlePage(p: Props) {
  const article = await find(p);
  if (!article) notFound();
  const env = serverEnv();
  const session = await readSession(env, (await cookies()).get(SESSION_COOKIE)?.value);
  if (!session) redirect(`/auth/login?to=/support/help/${article.slug}`);

  return (
    <div className="app">
      <TopBar current="/support" email={session.email || session.sub} />
      <main className="app__body sup-page">
        <ArticleView slug={article.slug} statusUrl={env.STATUS_URL ?? null} />
      </main>
    </div>
  );
}
