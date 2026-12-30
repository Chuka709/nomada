'use client';
// Газрын зургийн жагсаалтын дээр: шинэ байгууллага дараагийн алхмаа эндээс олно.
import { t } from '@/i18n/t';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { cardClosed, closeCard, doneCount, getSteps, nextStep, STEP, type Step } from './onboarding-api';

export function StartCard({ user }: { user: string }) {
  const [steps, setSteps] = useState<Step[]>([]);
  useEffect(() => {
    if (cardClosed(user)) return;
    let stopped = false;
    getSteps().then(
      (s) => {
        if (stopped) return;
        setSteps(s);
        if (s.length > 0 && s.every((x) => x.done)) closeCard(user);
      },
      // Туслах карт: алдааг жагсаалт, газрын зураг өөрөө харуулна.
      () => undefined,
    );
    return () => {
      stopped = true;
    };
  }, [user]);
  const next = nextStep(steps);
  if (!next) return null;
  const done = doneCount(steps);
  return (
    <section className="start-card" aria-label={t('Эхлэх алхам')}>
      <div className="start-card__head">
        <Link href="/support/help">
          {t('Эхлэх алхам')}{' '}
          <span className="nm-muted nm-num">
            {done}/{steps.length}
          </span>
        </Link>
        <button
          type="button"
          className="nm-btn nm-btn--ghost nm-btn--icon nm-btn--sm"
          aria-label={t('Эхлэх алхмыг нуух')}
          title={t('Нуух. «Дэмжлэг → Тусламж»-аас дахин харна')}
          onClick={() => {
            closeCard(user);
            setSteps([]);
          }}
        >
          <svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true">
            <path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      <Track steps={steps} />
      <p className="nm-strong">{STEP[next.key].title}</p>
      <p className="nm-muted">{STEP[next.key].why}</p>
      <Link href={STEP[next.key].href} className="nm-btn nm-btn--primary nm-btn--sm">
        {STEP[next.key].action}
      </Link>
    </section>
  );
}

/** Замын зурвас: алхам бүр нэг хэсэг. */
export function Track({ steps }: { steps: readonly Step[] }) {
  const next = nextStep(steps);
  return (
    <div className="start-track" aria-hidden="true">
      {steps.map((s) => (
        <i key={s.key} className={s.done ? 'is-done' : s === next ? 'is-next' : undefined} />
      ))}
    </div>
  );
}
