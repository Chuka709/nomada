'use client';
// Тусламж (M09): хайлт, ирсэн хуудсандаа тохирох нийтлэл, эхлэх алхам, бүх сэдэв.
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
      <h1 className="nm-sr">Тусламж</h1>
      <div className="nm-search help-search">
        <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
          <circle cx="9" cy="9" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path d="M13.2 13.2L17 17" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
        <input
          type="search"
          className="nm-input"
          placeholder="Юу хийх гэж байна вэ? Жишээ нь: машин нэмэх"
          aria-label="Тусламжаас хайх"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
          }}
        />
      </div>
      {searching ? (
        <section aria-label="Хайлтын үр дүн">
          <p className="nm-sr" role="status">
            {found.length} нийтлэл олдлоо
          </p>
          {found.length > 0 ? <List articles={found} /> : <p>«{query.trim()}» олдсонгүй. Өөр үгээр хайж үзээрэй.</p>}
        </section>
      ) : (
        <>
          {here.length > 0 && (
            <section className="help-here">
              <h2>Таны байсан хуудсанд</h2>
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
      <span>Хариугаа олсонгүй юу?</span>
      <Link href="/support" className="nm-btn nm-btn--secondary nm-btn--sm">
        Дэмжлэгт бичих
      </Link>
    </p>
  );
}
