'use client';

// Дүрмийг сүүлийн 7 хоногийн түүхээр туршсан дүн.
import { durationText, verdict } from './rule-form';
import type { Preview } from './rules-api';

const number = (n: number): string => n.toLocaleString('mn-MN', { maximumFractionDigits: n < 10 ? 1 : 0 });
const two = (n: number): string => String(n).padStart(2, '0');
function when(iso: string): string {
  const d = new Date(iso);
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

const SHOWN_UNITS = 8;
const SHOWN_EXAMPLES = 10;

export function PreviewPanel({
  result,
  byGaps,
  stale,
  busy,
  disabled,
  onRun,
}: {
  result: Preview | null;
  /** Холболт тасрах дүрэм: түүхэнд зөвхөн цагийн завсар үлддэг. */
  byGaps: boolean;
  /** Туршсанаас хойш дүрэм өөрчлөгдсөн. */
  stale: boolean;
  busy: boolean;
  disabled: boolean;
  onRun: () => void;
}) {
  return (
    <aside className="ar-preview" aria-label="Түүхээр турших">
      <h2>Түүхээр турших</h2>
      <p className="nm-muted">Сүүлийн 7 хоногт энэ дүрэм байсан бол хэдэн анхааруулга гарах байсан бэ?</p>
      {byGaps && <p className="nm-muted">Төхөөрөмж дараа нь нөхөж илгээсэн бол тасарсан нь энд харагдахгүй.</p>}
      <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" disabled={disabled} onClick={onRun}>
        {busy ? 'Тооцож байна…' : result ? 'Дахин турших' : 'Турших'}
      </button>
      <div aria-live="polite">
        {result && (
          <div className={stale ? 'ar-result is-stale' : 'ar-result'}>
            {stale && <p className="ar-stale">Дүрэм өөрчлөгдсөн. Дахин туршина уу</p>}
            <Result r={result} />
          </div>
        )}
      </div>
    </aside>
  );
}

function Result({ r }: { r: Preview }) {
  const v = verdict(r);
  if (!v) {
    return (
      <p className="nm-muted">
        {r.units_total === 0
          ? 'Энэ дүрэмд хамаарах машин алга.'
          : r.units_without_sensor === r.units_total
            ? 'Эдгээр машинд ийм мэдрэгч алга: дүрэм ажиллахгүй.'
            : r.units_without_sensor > 0
              ? 'Ийм мэдрэгчтэй машинуудад сүүлийн 7 хоногт мэдээлэл ирээгүй байна.'
              : 'Эдгээр машинд сүүлийн 7 хоногт мэдээлэл ирээгүй байна.'}
      </p>
    );
  }
  const names = new Map(r.units.map((u) => [u.unit_id, u.name]));
  const top = r.units.filter((u) => u.alerts > 0);
  const most = top[0]?.alerts ?? 1;
  return (
    <>
      <p className="ar-big">
        <strong className="nm-num">{number(r.alerts_total)}</strong> анхааруулга
      </p>
      <p className="nm-muted">
        {number(r.units_checked)} машин, 7 хоног
        {r.alerts_total > 0 && ` · өдөрт дунджаар ${number(v.perDay)}`}
      </p>
      {r.units_checked < r.units_total && (
        <p className="nm-muted">
          Нийт {number(r.units_total)} машинаас {number(r.units_checked)}-ийг тооцсон.
        </p>
      )}
      {r.units_without_ignition > 0 && (
        <p className="nm-muted">
          {number(r.units_without_ignition)} машинд асаалт холбогдоогүй бололтой тул энэ нөхцөл ажиллахгүй.
        </p>
      )}
      {r.units_without_sensor > 0 && (
        <p className="nm-muted">{number(r.units_without_sensor)} машинд ийм мэдрэгч алга: энэ нөхцөл ажиллахгүй.</p>
      )}
      {v.noisy && (
        <p className="ar-noisy">
          Хэт олон байна: хүмүүс анзаарахаа болино. Хязгаар, үргэлжлэх хугацаа эсвэл завсрыг ихэсгээрэй.
        </p>
      )}
      {r.alerts_total === 0 && <p className="nm-muted">Нэг ч удаа биелээгүй. Нөхцөл хэт хатуу эсэхийг шалгаарай.</p>}
      {top.length > 0 && (
        <>
          <h3>Машинаар</h3>
          <ul className="ar-bars">
            {top.slice(0, SHOWN_UNITS).map((u) => (
              <li key={u.unit_id}>
                <span>{u.name}</span>
                <span className="nm-num">{number(u.alerts)}</span>
                <i aria-hidden="true" style={{ inlineSize: `${String((u.alerts / most) * 100)}%` }} />
              </li>
            ))}
          </ul>
          {top.length > SHOWN_UNITS && <p className="nm-muted">ба өөр {top.length - SHOWN_UNITS} машин</p>}
          <h3>Сүүлийн жишээ</h3>
          <ul className="ar-examples">
            {r.examples.slice(0, SHOWN_EXAMPLES).map((e) => (
              <li key={`${e.unit_id}${e.started_at}`}>
                <span className="nm-num">{when(e.notified_at)}</span>
                <span>{names.get(e.unit_id)}</span>
                <span className="nm-muted">
                  {[
                    e.ended_at === null
                      ? 'үргэлжилж буй'
                      : durationText((Date.parse(e.ended_at) - Date.parse(e.started_at)) / 1000),
                    e.max_speed_kmh !== null && e.max_speed_kmh > 0 ? `дээд ${String(e.max_speed_kmh)} км/ц` : '',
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
