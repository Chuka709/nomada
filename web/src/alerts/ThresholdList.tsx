// Босго зөвлөгч: ойролцоох хязгаар бүрд хэдэн анхааруулга гарах байсан. Дарахад хязгаарыг маягтад тавина.
import { localeTag, t } from '@/i18n/t';
import type { Thresholds } from './rule-form';

const TITLE: Record<Thresholds['kind'], string> = {
  speed: t('Хурдны хязгаараар'),
  sensor: t('Мэдрэгчийн хязгаараар'),
  duration: t('Үргэлжлэх хугацаагаар'),
};
const whole = (n: number): string => Math.round(n).toLocaleString(localeTag());

export function ThresholdList({
  x,
  days,
  advised,
  label,
  disabled,
  onPick,
}: {
  x: Thresholds;
  days: number;
  advised: number | null;
  label: (value: number) => string;
  disabled: boolean;
  onPick: (value: number) => void;
}) {
  return (
    <>
      <h3>{TITLE[x.kind]}</h3>
      <p className="nm-muted">{t('7 хоногт гарах байсан тоо, сарын тооцоо. Дарвал хязгаарыг сольж, дахин туршина.')}</p>
      <ul className="ar-steps">
        {x.options.map((o) => {
          const now = o.value === x.current;
          return (
            <li key={o.value}>
              <button
                type="button"
                className={now ? 'is-now' : undefined}
                aria-current={now || undefined}
                disabled={disabled || now}
                onClick={() => {
                  onPick(o.value);
                }}
              >
                <span className="ar-steps__value">
                  {label(o.value)}
                  {now && <small>{t('одоогийн')}</small>}
                  {o.value === advised && <small className="is-advised">{t('зөвлөмж')}</small>}
                </span>
                <span className="ar-steps__count nm-num">
                  <span>{whole(o.alerts)}</span>
                  <small>{t('сард ≈ {0}', whole((o.alerts / days) * 30))}</small>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}
