'use client';

// Тайлан захиалах маягт: хугацаа → машин → хүснэгт.
import { type SyntheticEvent, useEffect, useMemo, useState } from 'react';
import { PickList } from '@/alerts/PickList';
import { GeofencesError } from '@/geofences/geofence-api';
import { type BriefUnit, buildTree, type Group, listBriefUnits, listGroups } from '@/units/groups-api';
import { dateError, type Preset, PRESETS, presetDates } from './report-format';
import { createRun, type ReportOrder, type ReportRun, type TableKey, TABLES } from './reports-api';

const DEFAULT_TABLES: TableKey[] = ['summary', 'daily', 'trips', 'stops'];

export function NewReport({
  onCreated,
  onError,
}: {
  onCreated: (r: ReportRun) => void;
  onError: (err: unknown) => string;
}) {
  const [preset, setPreset] = useState<Preset>('yesterday');
  const [dates, setDates] = useState(() => presetDates('yesterday', new Date()));
  const [scope, setScope] = useState<ReportOrder['scope']>({
    all: true,
    unit_ids: [],
    group_ids: [],
  });
  const [tables, setTables] = useState<TableKey[]>(DEFAULT_TABLES);
  const [lists, setLists] = useState<{
    units: BriefUnit[];
    groups: Group[];
  } | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [error, setError] = useState<{
    field: 'dates' | 'scope' | 'tables' | 'form';
    text: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const picking = !scope.all;
  useEffect(() => {
    if (!picking || lists) return;
    let cancelled = false;
    Promise.all([listBriefUnits(), listGroups()]).then(
      ([units, groups]) => {
        if (!cancelled) setLists({ units, groups });
      },
      (err: unknown) => {
        if (cancelled) return;
        // Нягтлан гэх мэт: тайлан гаргах эрхтэй ч машины жагсаалт харах эрхгүй.
        setListError(
          err instanceof GeofencesError && err.status === 403
            ? 'Машины жагсаалтыг харах эрх танд алга. «Бүх машин»-аар гаргана уу'
            : onError(err),
        );
      },
    );
    return () => {
      cancelled = true;
    };
  }, [picking, lists, onError]);

  const groupOptions = useMemo(
    () =>
      buildTree(lists?.groups ?? []).map((n) => ({
        id: n.group.id,
        name: n.group.name,
        note: `${String(n.group.unit_count)} машин`,
        depth: n.depth,
      })),
    [lists],
  );
  const unitOptions = useMemo(
    () =>
      (lists?.units ?? []).map((u) => ({
        id: u.id,
        name: u.name,
        note: u.plate_number === u.name ? '' : (u.plate_number ?? ''),
      })),
    [lists],
  );

  const submit = async (e: SyntheticEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    if (busy) return;
    const range = preset === 'custom' ? dates : presetDates(preset, new Date());
    const bad = dateError(range.from, range.to);
    if (bad) {
      setError({ field: 'dates', text: bad });
      return;
    }
    if (picking && scope.unit_ids.length + scope.group_ids.length === 0) {
      setError({
        field: 'scope',
        text: 'Дор хаяж нэг машин эсвэл бүлэг сонгоно уу',
      });
      return;
    }
    if (tables.length === 0) {
      setError({ field: 'tables', text: 'Дор хаяж нэг хүснэгт сонгоно уу' });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onCreated(
        await createRun({
          tables,
          scope,
          from_date: range.from,
          to_date: range.to,
        }),
      );
    } catch (err) {
      setError({ field: 'form', text: onError(err) });
    } finally {
      setBusy(false);
    }
  };
  const fieldError = (field: string) =>
    error?.field === field ? (
      <span className="nm-field__error" role="alert">
        {error.text}
      </span>
    ) : null;

  return (
    <form className="rep-new" onSubmit={(e) => void submit(e)} noValidate>
      <h1 className="rep-new__title">Шинэ тайлан</h1>

      <fieldset className="ar-sec">
        <legend>Хугацаа</legend>
        <div className="nm-segmented rep-new__presets" role="group" aria-label="Хугацаа">
          {PRESETS.map((p) => (
            <button
              key={p.key}
              type="button"
              aria-pressed={preset === p.key}
              onClick={() => {
                setPreset(p.key);
                if (p.key !== 'custom') setDates(presetDates(p.key, new Date()));
              }}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="rep-new__dates">
          <input
            type="date"
            className="nm-input"
            aria-label="Эхлэх өдөр"
            aria-invalid={error?.field === 'dates'}
            value={dates.from}
            onChange={(e) => {
              setPreset('custom');
              setDates({ ...dates, from: e.target.value });
            }}
          />
          <span aria-hidden="true">–</span>
          <input
            type="date"
            className="nm-input"
            aria-label="Дуусах өдөр"
            aria-invalid={error?.field === 'dates'}
            value={dates.to}
            onChange={(e) => {
              setPreset('custom');
              setDates({ ...dates, to: e.target.value });
            }}
          />
        </div>
        {fieldError('dates')}
      </fieldset>

      <fieldset className="ar-sec">
        <legend>Машин</legend>
        <div className="nm-segmented" role="group" aria-label="Хамрах машин">
          {[true, false].map((all) => (
            <button
              key={String(all)}
              type="button"
              aria-pressed={scope.all === all}
              onClick={() => {
                setScope({ all, unit_ids: [], group_ids: [] });
                setListError(null);
              }}
            >
              {all ? 'Бүх машин' : 'Сонгосон машин, бүлэг'}
            </button>
          ))}
        </div>
        {picking &&
          (listError ? (
            <span className="nm-field__error" role="alert">
              {listError}
            </span>
          ) : (
            <div className="rep-new__pick">
              {groupOptions.length > 0 && (
                <PickList
                  label="Бүлэг"
                  hint="Дэд бүлгийн машин ч орно"
                  options={groupOptions}
                  value={scope.group_ids}
                  max={200}
                  onChange={(group_ids) => {
                    setScope({ ...scope, group_ids });
                  }}
                />
              )}
              <PickList
                label="Машин"
                options={lists ? unitOptions : null}
                value={scope.unit_ids}
                max={500}
                onChange={(unit_ids) => {
                  setScope({ ...scope, unit_ids });
                }}
              />
            </div>
          ))}
        {fieldError('scope')}
      </fieldset>

      <fieldset className="ar-sec">
        <legend>Хүснэгт</legend>
        <div className="rep-new__tables">
          {TABLES.map((t) => (
            <label key={t.key} className="rep-new__table">
              <input
                type="checkbox"
                className="nm-check"
                checked={tables.includes(t.key)}
                onChange={(e) => {
                  setTables(
                    TABLES.map((x) => x.key).filter((k) => (k === t.key ? e.target.checked : tables.includes(k))),
                  );
                }}
              />
              <span>
                {t.label}
                <span className="nm-muted rep-new__hint">{t.hint}</span>
              </span>
            </label>
          ))}
        </div>
        {fieldError('tables')}
      </fieldset>

      <div className="rep-new__foot">
        <button type="submit" className="nm-btn nm-btn--primary nm-btn--lg" disabled={busy}>
          {busy ? 'Илгээж байна…' : 'Тайлан гаргах'}
        </button>
        {fieldError('form')}
      </div>
    </form>
  );
}
