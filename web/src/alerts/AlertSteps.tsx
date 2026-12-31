// Анхааруулга дээрх арга хэмжээний жагсаалт: хэн, хэзээ хийснийг тэмдэглэнэ.
import { t } from '@/i18n/t';
import { whenText } from './alert-list';
import type { AlertDetail } from './alert-detail-api';

export function AlertSteps({
  steps,
  canAct,
  busy,
  onSet,
}: {
  steps: AlertDetail['steps'];
  canAct: boolean;
  busy: boolean;
  onSet: (step: string, done: boolean) => void;
}) {
  if (steps.length === 0) return null;
  const now = new Date();
  const done = steps.filter((s) => s.done !== null).length;
  return (
    <div className="al-steps">
      <h3>
        {t('Арга хэмжээ')} <span className="nm-muted nm-num">{`${String(done)}/${String(steps.length)}`}</span>
      </h3>
      <ul>
        {steps.map((s) => (
          <li key={s.text}>
            <label className={s.done ? 'is-done' : undefined}>
              <input
                type="checkbox"
                className="nm-check"
                checked={s.done !== null}
                disabled={!canAct}
                aria-disabled={busy}
                onChange={(e) => {
                  if (!busy) onSet(s.text, e.target.checked);
                }}
              />
              <span>{s.text}</span>
              {s.done && (
                <span className="nm-muted nm-num">
                  {s.done.user.name} · {whenText(s.done.at, now)}
                </span>
              )}
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}
