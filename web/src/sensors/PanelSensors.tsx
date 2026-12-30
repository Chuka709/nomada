'use client';
// Газрын зургийн самбар дахь мэдрэгчүүд: сүүлийн утга, хэмжсэн хугацаа; дарахад сүүлийн хэмжилт хүртэлх 24 цагийн график.
import { t } from '@/i18n/t';
import { Fragment, useEffect, useId, useState } from 'react';
import { userZone } from '@/ui/zone';
import { formatAge } from '@/units/units-list';
import { localUnit } from '@/ui/units';
import { type LastValue, sensorSeries } from './sensor-api';
import { valueText } from './sensor-form';
import { HistoryChart } from './SensorCharts';

const DAY = 86_400_000;
/** Үүнээс хуучин утгыг одоогийнх шиг тод харуулахгүй (unit-state ONLINE_WINDOW_MS). */
const FRESH_MS = 15 * 60_000;

export default function PanelSensors({
  unitId,
  list,
  now,
}: {
  unitId: string;
  list: readonly LastValue[];
  now: number;
}) {
  const id = useId();
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section className="unit-sensors" aria-label={t('Мэдрэгч')}>
      {list.map((s) => {
        const at = Date.parse(s.updated_at);
        const on = open === s.id;
        return (
          <Fragment key={s.id}>
            <button
              type="button"
              aria-expanded={on}
              aria-controls={`${id}-${s.id}`}
              data-old={now - at > FRESH_MS}
              onClick={() => {
                setOpen(on ? null : s.id);
              }}
            >
              <span>{s.name}</span>
              <b>{s.value === null ? t('Хүрээнээс гадуур') : shownValue(s)}</b>
              <small>{formatAge(at, now)}</small>
            </button>
            <div id={`${id}-${s.id}`} hidden={!on}>
              {on && <DayChart unitId={unitId} sensor={s} />}
            </div>
          </Fragment>
        );
      })}
    </section>
  );
}

/** Литр, км-ээр тохируулсан бол хэрэглэгчийн сонгосон нэгжээр. */
function shownValue(s: LastValue): string {
  const { unit, factor } = localUnit(s.unit ?? '');
  return valueText((s.value ?? 0) * factor, { kind: s.kind, unit });
}

function DayChart({ unitId, sensor }: { unitId: string; sensor: LastValue }) {
  // Нээсэн мөчийн цонх: шинэ утга ирэх бүрд график үсрэхгүй. Чимээгүй машинд сүүлийн хэмжилтээс нь ухарна.
  const [to] = useState(() => Date.parse(sensor.updated_at) + 1);
  const [data, setData] = useState<{ t: number; min: number; max: number; last: number }[] | null>(null);
  const [error, setError] = useState('');
  const from = to - DAY;
  const { id } = sensor;
  const { unit, factor } = localUnit(sensor.unit ?? '');
  useEffect(() => {
    let gone = false;
    sensorSeries(unitId, id, { from, to, points: 200 }).then(
      (r) => {
        if (!gone)
          setData(
            r.data.map((d) => ({
              t: Date.parse(d.time),
              min: d.min * factor,
              max: d.max * factor,
              last: d.last * factor,
            })),
          );
      },
      (err: unknown) => {
        if (!gone) setError(err instanceof Error ? err.message : t('График ачаалагдсангүй'));
      },
    );
    return () => {
      gone = true;
    };
  }, [unitId, id, from, to, factor]);
  if (error) {
    return (
      <p className="nm-field__error" role="alert">
        {error}
      </p>
    );
  }
  if (!data) return <p className="nm-muted">{t('Ачаалж байна…')}</p>;
  if (data.length === 0) return <p className="nm-muted">{t('Энэ 24 цагт зөв хүрээнд хэмжилт алга.')}</p>;
  return (
    <>
      <p className="nm-muted">{t('Сүүлийн хэмжилт хүртэлх 24 цаг')}</p>
      <HistoryChart data={data} from={from} to={to} tz={userZone()} kind={sensor.kind} unit={unit} />
    </>
  );
}
