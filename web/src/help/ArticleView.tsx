'use client';
import Link from 'next/link';
import { ITEM_LABEL } from '@/billing/module-text';
import { useModules } from '@/shell/modules-store';
import { SupportTabs } from '@/support/SupportTabs';
import { ArticleBody } from './ArticleBody';
import type { Article } from './articles';
import { HELP } from './articles';
import { AskSupport, List } from './HelpCentre';

export function ArticleView({ article, statusUrl }: { article: Article; statusUrl: string | null }) {
  const modules = useModules();
  const off = article.module && modules && !modules.includes(article.module) ? article.module : null;
  // `article` серверээс хуулбараар ирнэ: slug-аар жишнэ.
  const siblings = (HELP.find((g) => g.articles.some((a) => a.slug === article.slug))?.articles ?? []).filter(
    (a) => a.slug !== article.slug,
  );
  return (
    <div className="sup">
      <SupportTabs current="help" statusUrl={statusUrl} />
      <Link href="/support/help" className="nm-btn nm-btn--ghost nm-btn--sm sup__back">
        ← Бүх сэдэв
      </Link>
      <article className="help-article">
        <h1>{article.title}</h1>
        {off && (
          <p className="nm-muted">
            «{ITEM_LABEL[off]}» модуль танай байгууллагад идэвхгүй байна.{' '}
            <Link href="/settings/billing">Модуль, үнэ</Link>
          </p>
        )}
        <ArticleBody body={article.body} />
      </article>
      {siblings.length > 0 && (
        <section className="help-more">
          <h2>Холбоотой</h2>
          <List articles={siblings} />
        </section>
      )}
      <AskSupport />
    </div>
  );
}
