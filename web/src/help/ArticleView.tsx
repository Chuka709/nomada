'use client';
import { t } from '@/i18n/t';
import Link from 'next/link';
import { ITEM_LABEL } from '@/billing/module-text';
import { useModules } from '@/shell/modules-store';
import { SupportTabs } from '@/support/SupportTabs';
import { ArticleBody } from './ArticleBody';
import { ARTICLES, HELP } from './articles';
import { AskSupport, List } from './HelpCentre';

export function ArticleView({ slug, statusUrl }: { slug: string; statusUrl: string | null }) {
  const modules = useModules();
  // Сервер зөвхөн slug өгнө: орчуулсан бичвэр хөтчид бий.
  const article = ARTICLES.find((a) => a.slug === slug);
  if (!article) return null;
  const off = article.module && modules && !modules.includes(article.module) ? article.module : null;
  const siblings = (HELP.find((g) => g.articles.includes(article))?.articles ?? []).filter((a) => a !== article);
  return (
    <div className="sup">
      <SupportTabs current="help" statusUrl={statusUrl} />
      <Link href="/support/help" className="nm-btn nm-btn--ghost nm-btn--sm sup__back">
        {t('← Бүх сэдэв')}
      </Link>
      <article className="help-article">
        <h1>{article.title}</h1>
        {off && (
          <p className="nm-muted">
            {t('«{0}» модуль танай байгууллагад идэвхгүй байна.', ITEM_LABEL[off])}{' '}
            <Link href="/settings/billing">{t('Модуль, үнэ')}</Link>
          </p>
        )}
        <ArticleBody body={article.body} />
      </article>
      {siblings.length > 0 && (
        <section className="help-more">
          <h2>{t('Холбоотой')}</h2>
          <List articles={siblings} />
        </section>
      )}
      <AskSupport />
    </div>
  );
}
