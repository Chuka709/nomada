import Link from 'next/link';
import type { ReactNode } from 'react';
import type { Language } from '@/i18n/t';
import { Logo } from '@/shell/Logo';
import { LanguagePicker } from './LanguagePicker';
import { MenuScroll } from './MenuScroll';
import { GROUPS, inGroup } from './spec';
import type { Say } from './text';

/** Нэвтрэлтгүй нээлттэй хуудас: харилцагчийн программист Nomada-д бүртгэлгүй байж болно. */
export function DocsPage(o: { say: Say; lang: Language; current: string; children: ReactNode }) {
  const { say } = o;
  return (
    <div className="dv">
      <header className="dv-top">
        <Link href="/developers" className="dv-top__brand">
          <Logo />
          <span>{say('Хөгжүүлэгчид')}</span>
        </Link>
        <LanguagePicker current={o.lang} label={say('Хэл')} />
        {/* Бүрэн ачаална: нэвтрээгүй бол нэвтрэх хуудас руу өөр хаягт чиглүүлнэ. */}
        <a href="/settings/api-keys" className="nm-btn nm-btn--secondary nm-btn--sm">
          {say('Түлхүүр авах')}
        </a>
      </header>
      <div className="dv-body">
        <MenuScroll key={o.current} label={say('Баримтын цэс')}>
          <details open={false}>
            <summary>{say('Цэс')}</summary>
            <Menu {...o} />
          </details>
          <div className="dv-nav__wide">
            <Menu {...o} />
          </div>
        </MenuScroll>
        <main className="dv-main">{o.children}</main>
      </div>
    </div>
  );
}

function Menu({ say, current }: { say: Say; current: string }) {
  const item = (href: string, text: string, method?: string) => (
    <li key={href}>
      <Link href={href} prefetch={false} aria-current={current === href ? 'page' : undefined}>
        <span>{text}</span>
        {method !== undefined && method !== 'GET' && <i className="dv-verb">{method}</i>}
      </Link>
    </li>
  );
  return (
    <>
      <ul>
        {item('/developers', say('Эхлэх заавар'))}
        {item('/developers/webhooks', 'Webhook')}
      </ul>
      {GROUPS.map((g) => (
        <section key={g.title}>
          <h2>{say(g.title)}</h2>
          <ul>{inGroup(g.tags).map((op) => item(`/developers/${op.slug}`, say(op.title), op.method))}</ul>
        </section>
      ))}
    </>
  );
}
