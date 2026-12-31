'use client';

// Дүрмийг сүүлийн 7 хоногийн түүхээр туршсан дүн.
import type { ReactNode } from 'react';
import { localeTag, t } from '@/i18n/t';
import { dateTime, userZone } from '@/ui/zone';
import { speedText } from '@/ui/units';
import { advisedThreshold, durationText, type Thresholds, verdict } from './rule-form';
import type { Preview } from './rules-api';
import { ThresholdList } from './ThresholdList';

const number = (n: number): string => n.toLocaleString(localeTag(), { maximumFractionDigits: n < 10 ? 1 : 0 });
const when = (iso: string): string => dateTime(Date.parse(iso), userZone()).slice(5, 16);

const SHOWN_UNITS = 8;
const SHOWN_EXAMPLES = 10;

export function PreviewPanel({
  result,
  byGaps,
  stale,
  busy,
  disabled,
  label,
  onRun,
  onThreshold,
}: {
  result: Preview | null;
  /** Холболт тасрах дүрэм: түүхэнд зөвхөн цагийн завсар үлддэг. */
  byGaps: boolean;
  /** Туршсанаас хойш дүрэм өөрчлөгдсөн. */
  stale: boolean;
  busy: boolean;
  disabled: boolean;
  label: (x: Thresholds, value: number) => string;
  onRun: () => void;
  onThreshold: (x: Thresholds, value: number) => void;
}) {
  return (
    <aside className="ar-preview" aria-label={t('Түүхээр турших')}>
      <h2>{t('Түүхээр турших')}</h2>
      <p className="nm-muted">{t('Сүүлийн 7 хоногт энэ дүрэм байсан бол хэдэн анхааруулга гарах байсан бэ?')}</p>
      {byGaps && <p className="nm-muted">{t('Төхөөрөмж дараа нь нөхөж илгээсэн бол тасарсан нь энд харагдахгүй.')}</p>}
      <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" disabled={disabled} onClick={onRun}>
        {busy ? t('Тооцож байна…') : result ? t('Дахин турших') : t('Турших')}
      </button>
      <div aria-live="polite">
        {result && (
          <div className={stale ? 'ar-result is-stale' : 'ar-result'}>
            {stale && <p className="ar-stale">{t('Дүрэм өөрчлөгдсөн. Дахин туршина уу')}</p>}
            <Result r={result}>
              {result.thresholds && (
                <ThresholdList
                  key={result.to}
                  x={result.thresholds}
                  days={(Date.parse(result.to) - Date.parse(result.from)) / 86_400_000}
                  advised={advisedThreshold(result)}
                  label={(value) => (result.thresholds ? label(result.thresholds, value) : '')}
                  disabled={disabled || stale}
                  onPick={(value) => {
                    if (result.thresholds) onThreshold(result.thresholds, value);
                  }}
                />
              )}
            </Result>
          </div>
        )}
      </div>
    </aside>
  );
}

function Result({ r, children }: { r: Preview; children: ReactNode }) {
  const v = verdict(r);
  if (!v) {
    return (
      <p className="nm-muted">
        {r.units_total === 0
          ? t('Энэ дүрэмд хамаарах машин алга.')
          : r.units_without_sensor === r.units_total
            ? t('Эдгээр машинд ийм мэдрэгч алга: дүрэм ажиллахгүй.')
            : r.units_without_sensor > 0
              ? t('Ийм мэдрэгчтэй машинуудад сүүлийн 7 хоногт мэдээлэл ирээгүй байна.')
              : t('Эдгээр машинд сүүлийн 7 хоногт мэдээлэл ирээгүй байна.')}
      </p>
    );
  }
  const names = new Map(r.units.map((u) => [u.unit_id, u.name]));
  const top = r.units.filter((u) => u.alerts > 0);
  const most = top[0]?.alerts ?? 1;
  return (
    <>
      <p className="ar-big">
        <strong className="nm-num">{number(r.alerts_total)}</strong> {t('анхааруулга')}
      </p>
      <p className="nm-muted">
        {t(
          '{0} машин, 7 хоног{1}',
          number(r.units_checked),
          r.alerts_total > 0 && t(' · өдөрт дунджаар {0}', number(v.perDay)),
        )}
      </p>
      {r.units_checked < r.units_total && (
        <p className="nm-muted">
          {t('Нийт {0} машинаас {1}-ийг тооцсон.', number(r.units_total), number(r.units_checked))}
        </p>
      )}
      {r.units_without_ignition > 0 && (
        <p className="nm-muted">
          {t('{0} машинд асаалт холбогдоогүй бололтой тул энэ нөхцөл ажиллахгүй.', number(r.units_without_ignition))}
        </p>
      )}
      {r.units_without_sensor > 0 && (
        <p className="nm-muted">
          {t('{0} машинд ийм мэдрэгч алга: энэ нөхцөл ажиллахгүй.', number(r.units_without_sensor))}
        </p>
      )}
      {v.noisy && (
        <p className="ar-noisy">
          {t('Хэт олон байна: хүмүүс анзаарахаа болино. Хязгаар, үргэлжлэх хугацаа эсвэл завсрыг ихэсгээрэй.')}
        </p>
      )}
      {r.alerts_total === 0 && (
        <p className="nm-muted">{t('Нэг ч удаа биелээгүй. Нөхцөл хэт хатуу эсэхийг шалгаарай.')}</p>
      )}
      {children}
      {top.length > 0 && (
        <>
          <h3>{t('Машинаар')}</h3>
          <ul className="ar-bars">
            {top.slice(0, SHOWN_UNITS).map((u) => (
              <li key={u.unit_id}>
                <span>{u.name}</span>
                <span className="nm-num">{number(u.alerts)}</span>
                <i aria-hidden="true" style={{ inlineSize: `${String((u.alerts / most) * 100)}%` }} />
              </li>
            ))}
          </ul>
          {top.length > SHOWN_UNITS && <p className="nm-muted">{t('ба өөр {0} машин', top.length - SHOWN_UNITS)}</p>}
          <h3>{t('Сүүлийн жишээ')}</h3>
          <ul className="ar-examples">
            {r.examples.slice(0, SHOWN_EXAMPLES).map((e) => (
              <li key={`${e.unit_id}${e.started_at}`}>
                <span className="nm-num">{when(e.notified_at)}</span>
                <span>{names.get(e.unit_id)}</span>
                <span className="nm-muted">
                  {[
                    e.ended_at === null
                      ? t('үргэлжилж буй')
                      : durationText((Date.parse(e.ended_at) - Date.parse(e.started_at)) / 1000),
                    e.max_speed_kmh !== null && e.max_speed_kmh > 0 ? t('дээд {0}', speedText(e.max_speed_kmh)) : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
