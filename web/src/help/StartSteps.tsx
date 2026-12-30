'use client';
import { t } from '@/i18n/t';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Track } from './StartCard';
import { doneCount, getSteps, nextStep, STEP, type Step } from './onboarding-api';

/** «Тусламж» хуудсан дахь бүтэн жагсаалт. Бүгд хийгдсэн, эсвэл тохируулах эрхгүй бол харагдахгүй. */
export function StartSteps() {
  const [steps, setSteps] = useState<Step[]>([]);
  useEffect(() => {
    let stopped = false;
    const load = () => {
      if (document.visibilityState === 'hidden') return;
      getSteps().then(
        (s) => {
          if (!stopped) setSteps(s);
        },
        // Тусламж өөрөө нээлттэй хэвээр.
        () => undefined,
      );
    };
    load();
    // Өөр табд алхмаа хийгээд буцаж ирэхэд.
    document.addEventListener('visibilitychange', load);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', load);
    };
  }, []);
  if (steps.length === 0 || steps.every((s) => s.done)) return null;
  const next = nextStep(steps);
  return (
    <section className="start" aria-labelledby="start-title">
      <div className="start__head">
        <h2 id="start-title">{t('Эхлэх алхам')}</h2>
        <span className="nm-muted nm-num">{t('{0}-аас {1} хийсэн', steps.length, doneCount(steps))}</span>
      </div>
      <Track steps={steps} />
      <ol>
        {steps.map((s) => (
          <li key={s.key} className={s.done ? 'is-done' : s === next ? 'is-next' : undefined}>
            <Mark done={s.done} />
            <div>
              <Link href={`/support/help/${STEP[s.key].help}`}>{STEP[s.key].title}</Link>
              {!s.done && (
                <p className="nm-muted">{s.done === null ? t('Одоогоор шалгаж чадсангүй') : STEP[s.key].why}</p>
              )}
            </div>
            {s.done === false && (
              <Link
                href={STEP[s.key].href}
                className={`nm-btn nm-btn--sm ${s === next ? 'nm-btn--primary' : 'nm-btn--ghost'}`}
              >
                {STEP[s.key].action}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

function Mark({ done }: { done: boolean | null }) {
  return (
    <svg viewBox="0 0 20 20" width="20" height="20" role="img" aria-label={done ? t('Хийсэн') : t('Хийгээгүй#алхам')}>
      <circle cx="10" cy="10" r="7.5" />
      {done && <path d="M6.6 10.2l2.3 2.3 4.5-4.8" />}
    </svg>
  );
}
