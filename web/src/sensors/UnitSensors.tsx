'use client';
// Машины хуудсан дахь «Мэдрэгч»: тохируулсан мэдрэгчүүд, шинийг нэмэх.
import { t } from '@/i18n/t';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { GeofencesError } from '@/geofences/geofence-api';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { ListState } from '@/users/ListState';
import { KIND_LABEL, listSensors, MAX_SENSORS, type Sensor } from './sensor-api';

/** «power, pwr_ext · 5 цэгийн хүснэгт · 2 үе». */
export function summary(s: Sensor): string {
  const points = s.calibrations.at(-1)?.table.length ?? 0;
  return [
    s.sources.map((x) => x.param).join(', '),
    points > 0 && t('{0} цэгийн хүснэгт', String(points)),
    s.calibrations.length > 1 && t('{0} үе', String(s.calibrations.length)),
  ]
    .filter(Boolean)
    .join(' · ');
}

export default function UnitSensors({ unitId }: { unitId: string }) {
  const { block, handle } = useSettingsErrors();
  const [list, setList] = useState<Sensor[] | null>(null);
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const [version, setVersion] = useState(0);
  const retry = useCallback(() => {
    setVersion((n) => n + 1);
  }, []);
  useEffect(() => {
    let gone = false;
    listSensors(unitId).then(
      (r) => {
        if (gone) return;
        setList(r.data);
        setFailed(null);
      },
      (err: unknown) => {
        if (!gone) setFailed({ text: handle(err), forbidden: err instanceof GeofencesError && err.status === 403 });
      },
    );
    return () => {
      gone = true;
    };
  }, [unitId, version, handle]);

  if (block || failed || !list) {
    return (
      <ListState
        block={block}
        loading={!list}
        failed={failed}
        forbidden={t('Мэдрэгчийг байршил харах эрхтэй хүн харна')}
        retry={retry}
      />
    );
  }
  return (
    <div className="unit-device">
      {list.length === 0 ? (
        <p className="unit-device__none">{t('Мэдрэгч нэмээгүй байна.')}</p>
      ) : (
        <ul className="sn-list">
          {list.map((s) => (
            <li key={s.id}>
              <Link href={`/units/${unitId}/sensors/${s.id}`}>{s.name}</Link>
              <span>{s.unit ? `${KIND_LABEL[s.kind]}, ${s.unit}` : KIND_LABEL[s.kind]}</span>
              <span className="nm-muted">{summary(s)}</span>
            </li>
          ))}
        </ul>
      )}
      {list.length < MAX_SENSORS && (
        <div className="unit-form__retire">
          <Link href={`/units/${unitId}/sensors/new`} className="nm-btn nm-btn--secondary">
            {t('Мэдрэгч нэмэх')}
          </Link>
        </div>
      )}
    </div>
  );
}
