'use client';
// Тусламж (M09): хайлт, ирсэн хуудсандаа тохирох нийтлэл, эхлэх алхам, бүх сэдэв.
import { t } from '@/i18n/t';
import Link from 'next/link';
import { useDeferredValue, useMemo, useState } from 'react';
import { SupportTabs } from '@/support/SupportTabs';
import { type Article, HELP } from './articles';
import { helpFor, searchHelp } from './search';
import { StartSteps } from './StartSteps';

export function HelpCentre({ from, statusUrl }: { from: string | null; statusUrl: string | null }) {
  const [text, setText] = useState('');
  const query = useDeferredValue(text);
  const found = useMemo(() => searchHelp(query), [query]);
  const here = helpFor(from);
  const searching = query.trim().length > 1;
  return (
    <div className="sup">
      <SupportTabs current="help" statusUrl={statusUrl} />
      <h1 className="nm-sr">{t('Тусламж')}</h1>
      <div className="nm-search help-search">
        <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
          <circle cx="9" cy="9" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path d="M13.2 13.2L17 17" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
        <input
          type="search"
          className="nm-input"
          placeholder={t('Юу хийх гэж байна вэ? Жишээ нь: машин нэмэх')}
          aria-label={t('Тусламжаас хайх')}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
          }}
        />
      </div>
      {searching ? (
        <section aria-label={t('Хайлтын үр дүн')}>
          <p className="nm-sr" role="status">
            {t('{0} нийтлэл олдлоо', found.length)}
          </p>
          {found.length > 0 ? (
            <List articles={found} />
          ) : (
            <p>{t('«{0}» олдсонгүй. Өөр үгээр хайж үзээрэй.', query.trim())}</p>
          )}
        </section>
      ) : (
        <>
          {here.length > 0 && (
            <section className="help-here">
              <h2>{t('Таны байсан хуудсанд')}</h2>
              <List articles={here} />
            </section>
          )}
          <StartSteps />
          <div className="help-groups">
            {HELP.map((g) => (
              <section key={g.title}>
                <h2>{g.title}</h2>
                <List articles={g.articles} />
              </section>
            ))}
          </div>
        </>
      )}
      <AskSupport />
    </div>
  );
}

export function List({ articles }: { articles: readonly Article[] }) {
  return (
    <ul className="help-list">
      {articles.map((a) => (
        <li key={a.slug}>
          <Link href={`/support/help/${a.slug}`}>{a.title}</Link>
          <span className="nm-muted">{a.about}</span>
        </li>
      ))}
    </ul>
  );
}

export function AskSupport() {
  return (
    <p className="help-ask">
      <span>{t('Хариугаа олсонгүй юу?')}</span>
      <Link href="/support" className="nm-btn nm-btn--secondary nm-btn--sm">
        {t('Дэмжлэгт бичих')}
      </Link>
    </p>
  );
}
