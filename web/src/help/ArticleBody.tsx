import Link from 'next/link';
import { t } from '@/i18n/t';
import type { Block } from './articles';
import { pieces } from './search';

export function ArticleBody({ body }: { body: readonly Block[] }) {
  return (
    <div className="help-body">
      {body.map((b, i) => {
        if (typeof b === 'string') {
          return (
            <p key={i}>
              <Line text={b} />
            </p>
          );
        }
        const items = ('steps' in b ? b.steps : b.list).map((t, j) => (
          <li key={j}>
            <Line text={t} />
          </li>
        ));
        return 'steps' in b ? <ol key={i}>{items}</ol> : <ul key={i}>{items}</ul>;
      })}
    </div>
  );
}

function Line({ text }: { text: string }) {
  return pieces(text).map((p, i) => {
    if ('label' in p) return <b key={i}>{t('«{0}»', p.label)}</b>;
    if ('href' in p) {
      return (
        <Link key={i} href={p.href}>
          {p.text}
        </Link>
      );
    }
    return p.text;
  });
}
