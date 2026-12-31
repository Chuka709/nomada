'use client';
// Тохиргоо хуулах, загвар хэрэглэх хуудсуудын хамтын хэсэг (M08).
import { t } from '@/i18n/t';
import { useId, useMemo, useState } from 'react';
import { PickList } from '@/alerts/PickList';
import type { Sensor } from '@/sensors/sensor-api';
import {
  type CopyOption,
  type CopyResult,
  inGroup,
  labelOf,
  MAX_COPY,
  MAX_SENSOR_ROWS,
  sensorChange,
  valueText,
} from './copy-api';
import { type BriefUnit, buildTree, type Group } from './groups-api';
import type { FieldDef } from './units-list';

/** Урьдчилан харахад зурах мөр: үлдсэнийг тоогоор. */
const SHOWN = 100;

/** Машин сонгох: бүлгээр шүүж, бүгдийг нэг дор. */
export function UnitPicker({
  units,
  groups,
  sensors,
  picked,
  busy,
  noteOf,
  onChange,
}: {
  units: readonly BriefUnit[];
  groups: readonly Group[];
  /** Хуулах мэдрэгчийн тоо: машинтай үржүүлсэн хязгаартай. */
  sensors: number;
  picked: readonly string[];
  busy: boolean;
  noteOf?: (unitId: string) => string;
  onChange: (ids: string[]) => void;
}) {
  const [group, setGroup] = useState('');
  const groupId = useId();
  const candidates = useMemo(() => inGroup(units, groups, group), [units, groups, group]);
  const missing = candidates.filter((u) => !picked.includes(u.id));
  return (
    <div className="uc-units">
      {groups.length > 0 && (
        <div className="nm-field">
          <label className="nm-field__label" htmlFor={groupId}>
            {t('Бүлгээр шүүх')}
          </label>
          <select
            id={groupId}
            className="nm-select"
            value={group}
            onChange={(e) => {
              setGroup(e.target.value);
            }}
          >
            <option value="">{t('Бүх машин')}</option>
            {buildTree(groups).map(({ group: g, depth }) => (
              <option key={g.id} value={g.id}>
                {'\u00a0'.repeat(depth * 3)}
                {g.name}
              </option>
            ))}
          </select>
        </div>
      )}
      <fieldset className="uc-pick" disabled={busy}>
        <PickList
          label={t('Машин')}
          options={candidates.map((u) => ({
            id: u.id,
            name: u.name,
            note: [u.plate_number === u.name ? '' : (u.plate_number ?? ''), noteOf?.(u.id) ?? '']
              .filter(Boolean)
              .join(' · '),
          }))}
          value={picked}
          max={MAX_COPY}
          empty={t('Энд өөр машин алга')}
          onChange={onChange}
        />
        {sensors * picked.length > MAX_SENSOR_ROWS && (
          <p className="nm-field__error" role="alert">
            {t(
              '{0} мэдрэгчийг нэг удаад {1} хүртэл машинд хуулна. Машинаа хэсэгчлэн сонгоно уу.',
              sensors,
              Math.floor(MAX_SENSOR_ROWS / sensors),
            )}
          </p>
        )}
        <div className="uc-pick__acts">
          <button
            type="button"
            className="nm-btn nm-btn--ghost nm-btn--sm"
            disabled={missing.length === 0 || picked.length >= MAX_COPY}
            onClick={() => {
              onChange([...picked, ...missing.map((u) => u.id)].slice(0, MAX_COPY));
            }}
          >
            {t('Бүгдийг сонгох ({0})', candidates.length)}
          </button>
          {picked.length > 0 && (
            <button
              type="button"
              className="nm-btn nm-btn--ghost nm-btn--sm"
              onClick={() => {
                onChange([]);
              }}
            >
              {t('Сонголтыг арилгах')}
            </button>
          )}
        </div>
      </fieldset>
    </div>
  );
}

/** Хуулах зүйлсийн жагсаалт: талбар, мэдрэгч. */
export function Options({
  list,
  keys,
  busy,
  onPick,
}: {
  list: readonly CopyOption[];
  keys: readonly string[];
  busy: boolean;
  onPick: (key: string, on: boolean) => void;
}) {
  const filled = list.filter((o) => o.value !== null);
  const empty = list.filter((o) => o.value === null);
  return (
    <div>
      <ul className="uc-fields">
        {filled.map((o) => (
          <li key={o.key}>
            <label>
              <input
                type="checkbox"
                className="nm-check"
                checked={keys.includes(o.key)}
                disabled={busy}
                onChange={(e) => {
                  onPick(o.key, e.target.checked);
                }}
              />
              <span>{o.label}</span>
              <span className="nm-muted">{o.value}</span>
            </label>
          </li>
        ))}
      </ul>
      {empty.length > 0 && (
        <p className="nm-muted uc-empty">{t('Бөглөөгүй тул хуулахгүй: {0}', empty.map((o) => o.label).join(', '))}</p>
      )}
    </div>
  );
}

export interface ChangeContext {
  options: readonly CopyOption[];
  sensors: readonly Sensor[];
  defs: readonly FieldDef[];
}
/** Машин бүрд юу өөрчлөгдөх. */
export function Changes({
  result,
  loaded,
  calibration,
}: {
  result: CopyResult;
  loaded: ChangeContext;
  calibration: boolean;
}) {
  if (result.changed.length === 0) return <p className="nm-muted">{t('Сонгосон машинууд аль хэдийн ижил утгатай.')}</p>;
  const to = new Map(loaded.options.map((o) => [o.key, o.value]));
  const rest = result.changed.length - SHOWN;
  return (
    <div>
      <ul className="uc-changes">
        {result.changed.slice(0, SHOWN).map((u) => (
          <li key={u.unit_id}>
            <b>{u.name}</b>
            <span>
              {u.changes.map((c) => {
                const sensor = sensorChange(c, loaded.sensors, calibration);
                return (
                  <span key={c.field}>
                    <span className="nm-muted">{sensor?.name ?? labelOf(c.field, loaded.defs)}:</span>{' '}
                    {sensor?.text ?? `${valueText(c.field, c.from, loaded.defs)} → ${to.get(c.field) ?? ''}`}
                  </span>
                );
              })}
            </span>
          </li>
        ))}
      </ul>
      {rest > 0 && <p className="nm-muted">{t('Дахиад {0} машин.', rest)}</p>}
    </div>
  );
}
