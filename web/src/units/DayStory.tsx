'use client';
// Машины нэг өдөр үгээр: дээр нь товч, доор нь цагийн дараалал. Замыг тоглуулах шаардлагагүй.
import { t } from '@/i18n/t';
import { useCallback, useState } from 'react';
import { addressKey, addressText } from '@/addresses/addresses-api';
import { useAddresses } from '@/addresses/use-addresses';
import { useSource } from '@/today/use-source';
import { addDays } from '@/ui/zone';
import { dayLines, daySentences, loadDay, today } from './day-story';

const EVERY_MS = 60_000;
/** Хожуу ирсэн мэдээллээс бусдаар өнгөрсөн өдөр өөрчлөгдөхгүй. */
const PAST_MS = 30 * 60_000;

export function DayStory({ unitId }: { unitId: string }) {
  // null — «өнөөдөр»: хуудас шөнө дунд нээлттэй байсан ч шинэ өдөр рүү шилжинэ.
  const [picked, setPicked] = useState<string | null>(null);
  const [last, setLast] = useState(() => today(Date.now()));
  const day = picked ?? last;
  const go = (to: string) => {
    const now = today(Date.now());
    setLast(now);
    setPicked(to >= now ? null : to);
  };
  return (
    <section className="unit-view__day" aria-labelledby="unit-day">
      <div className="unit-view__dayhead">
        <h2 id="unit-day">{picked === null ? t('Өнөөдөр') : t('Өдрийн түүх')}</h2>
        <div className="unit-view__pager">
          <button
            type="button"
            className="nm-btn nm-btn--secondary nm-btn--icon"
            aria-label={t('Өмнөх өдөр')}
            onClick={() => {
              go(addDays(day, -1));
            }}
          >
            ‹
          </button>
          <input
            type="date"
            className="nm-input nm-num"
            aria-label={t('Өдөр')}
            value={day}
            max={last}
            onChange={(e) => {
              if (/^\d{4}-\d\d-\d\d$/.test(e.target.value) && e.target.value > '2000') go(e.target.value);
            }}
          />
          <button
            type="button"
            className="nm-btn nm-btn--secondary nm-btn--icon"
            aria-label={t('Дараагийн өдөр')}
            disabled={picked === null}
            onClick={() => {
              go(addDays(day, 1));
            }}
          >
            ›
          </button>
        </div>
      </div>
      <Day key={`${unitId} ${day}`} unitId={unitId} day={day} isToday={picked === null} onDay={setLast} />
    </section>
  );
}

function Day({
  unitId,
  day,
  isToday,
  onDay,
}: {
  unitId: string;
  day: string;
  isToday: boolean;
  onDay: (day: string) => void;
}) {
  const load = useCallback(async () => {
    if (isToday) onDay(today(Date.now()));
    return loadDay(unitId, day);
  }, [unitId, day, isToday, onDay]);
  const { source, reload } = useSource(load, isToday ? EVERY_MS : PAST_MS);
  const list = source.state === 'ready' ? source.data : [];
  const lines = dayLines(list, isToday);
  const found = useAddresses(lines.flatMap((l) => (l.at ? [l.at] : [])));
  if (source.state === 'loading') return <p className="nm-muted">{t('Ачаалж байна…')}</p>;
  if (source.state === 'hidden') return <p className="nm-muted">{t('Явсан замыг харах эрх танд алга.')}</p>;
  if (source.state !== 'ready')
    return (
      <div className="nm-empty" role="alert">
        <p>{t('Өдрийн түүхийг ачаалж чадсангүй')}</p>
        <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" onClick={reload}>
          {t('Дахин оролдох')}
        </button>
      </div>
    );
  return (
    <>
      <p className="unit-view__story">{daySentences(list, isToday).join(' ')}</p>
      {source.failed && <p className="nm-muted">{t('Шинэчилж чадсангүй. Сүүлийн мэдээллийг харуулж байна.')}</p>}
      <ol className="unit-view__lines">
        {lines.map((l) => (
          <li key={l.id} data-kind={l.kind}>
            <time className="nm-num">{l.time}</time>
            <div>
              <span className="nm-strong">
                {l.at
                  ? (addressText(found.get(addressKey(l.at))) ?? `${l.at.lat.toFixed(5)}, ${l.at.lon.toFixed(5)}`)
                  : l.title}
              </span>
              <span className="nm-muted">{l.text}</span>
            </div>
          </li>
        ))}
      </ol>
    </>
  );
}
