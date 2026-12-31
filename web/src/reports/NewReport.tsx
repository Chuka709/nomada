'use client';

// Тайлан захиалах маягт: зорилго (хүснэгт) → хугацаа → машин.
import { t as tr } from '@/i18n/t';
import { type SyntheticEvent, useEffect, useMemo, useState } from 'react';
import { PickList, type PickOption } from '@/alerts/PickList';
import { useModules } from '@/shell/modules-store';
import { GeofencesError, listGeofences } from '@/geofences/geofence-api';
import { type BriefUnit, buildTree, type Group, listBriefUnits, listGroups } from '@/units/groups-api';
import { fromKmh, speedUnit, toKmh } from '@/ui/units';
import { GOALS, sameTables, type Start, tablesName } from './goals';
import { dateError, idleFuelOf, limitError, type Preset, PRESETS, presetDates } from './report-format';
import {
  createRun,
  myPermissions,
  type ReportOrder,
  type ReportRun,
  type ReportTemplate,
  type TableKey,
  TABLE_GROUPS,
  tableBlocked,
  TABLES,
  type TemplateInput,
} from './reports-api';
import { TemplateBar } from './TemplateBar';

const goneText = (n: number): string => tr('{0} сонголт устсан эсвэл танд харагдахгүй тул хасагдсан', String(n));

export function NewReport({
  start,
  onCreated,
  onError,
}: {
  /** Өмнөх тайлангийн сонголт; null бол хоосон маягт. */
  start: Start | null;
  onCreated: (r: ReportRun) => void;
  onError: (err: unknown) => string;
}) {
  const [preset, setPreset] = useState<Preset>(start?.preset ?? 'yesterday');
  const [dates, setDates] = useState(() => start?.dates ?? presetDates('yesterday', new Date()));
  const [asked, setScope] = useState<ReportOrder['scope']>(
    start?.order.scope ?? { all: true, unit_ids: [], group_ids: [] },
  );
  const [picked, setTables] = useState<readonly TableKey[]>(start?.tables ?? GOALS[0]?.tables ?? []);
  const [name, setName] = useState(start?.name ?? '');
  const [own, setOwn] = useState(false);
  const [lists, setLists] = useState<{
    units: BriefUnit[];
    groups: Group[];
  } | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [error, setError] = useState<{
    field: 'dates' | 'scope' | 'tables' | 'limit' | 'fuel' | 'zones' | 'form';
    text: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState(() => String(fromKmh(start?.order.speed_limit_kmh ?? 80)));
  const [lph, setLph] = useState(() => String(start?.order.idle_fuel_lph ?? ''));
  const [price, setPrice] = useState(() => String(start?.order.fuel_price ?? ''));
  const [allZones, setAllZones] = useState(!start?.order.geofence_ids.length);
  const [askedZones, setZoneIds] = useState<string[]>(start?.order.geofence_ids ?? []);
  const [zones, setZones] = useState<PickOption[] | null>(null);
  const [zonesError, setZonesError] = useState<string | null>(null);

  const modules = useModules();
  const [permissions, setPermissions] = useState<ReadonlySet<string> | null>(null);
  // Эрх, модуль нь хасагдсан хүснэгтийг өмнөх сонголтоос авчрахгүй.
  const allowed = (k: TableKey): boolean => tableBlocked(k, permissions, modules) === null;
  const tables = picked.filter(allowed);
  const limited = tables.includes('speeding') || tables.includes('driver_score');
  const goals = GOALS.map((g) => ({ ...g, tables: g.tables.filter(allowed) })).filter((g) => g.tables.length > 0);
  const goal = goals.find((g) => sameTables(g.tables, tables));
  // Загварт байгаа машин, бүлэг, геозон хожим устсан эсвэл энэ хүнд харагдахгүй байж болно: жагсаалт ирмэгц хасна.
  const known = useMemo(
    () =>
      lists ? { units: new Set(lists.units.map((u) => u.id)), groups: new Set(lists.groups.map((g) => g.id)) } : null,
    [lists],
  );
  const scope = known
    ? {
        ...asked,
        unit_ids: asked.unit_ids.filter((id) => known.units.has(id)),
        group_ids: asked.group_ids.filter((id) => known.groups.has(id)),
      }
    : asked;
  const zoneIds = zones ? askedZones.filter((id) => zones.some((z) => z.id === id)) : askedZones;
  const gone = asked.unit_ids.length + asked.group_ids.length - scope.unit_ids.length - scope.group_ids.length;
  const goneZones = askedZones.length - zoneIds.length;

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
            ? tr('Машины жагсаалтыг харах эрх танд алга. «Бүх машин»-аар гаргана уу')
            : onError(err),
        );
      },
    );
    return () => {
      cancelled = true;
    };
  }, [picking, lists, onError]);

  const pickingZones = tables.includes('geofence_visits') && !allZones;
  useEffect(() => {
    if (!pickingZones || zones) return;
    let cancelled = false;
    listGeofences().then(
      (list) => {
        if (!cancelled) setZones(list.map((g) => ({ id: g.id, name: g.name })));
      },
      (err: unknown) => {
        if (cancelled) return;
        setZonesError(
          err instanceof GeofencesError && err.status === 403
            ? tr('Геозоны жагсаалтыг харах эрх танд алга. «Бүх геозон»-оор гаргана уу')
            : onError(err),
        );
      },
    );
    return () => {
      cancelled = true;
    };
  }, [pickingZones, zones, onError]);

  useEffect(() => {
    let cancelled = false;
    void myPermissions().then((list) => {
      if (!cancelled) setPermissions(list);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const groupOptions = useMemo(
    () =>
      buildTree(lists?.groups ?? []).map((n) => ({
        id: n.group.id,
        name: n.group.name,
        note: tr('{0} машин', String(n.group.unit_count)),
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

  /** Хугацаанаас бусад сонголт; дутуу бол алдааг талбарынх нь дор харуулна. */
  const fuel = tables.includes('engine_hours') ? idleFuelOf(lph, price) : { value: {} };
  const selection = (): Omit<TemplateInput, 'name' | 'period'> | null => {
    const bad = ((): NonNullable<typeof error> | null => {
      if (picking && scope.unit_ids.length + scope.group_ids.length === 0) {
        return { field: 'scope', text: tr('Дор хаяж нэг машин эсвэл бүлэг сонгоно уу') };
      }
      if (tables.length === 0) return { field: 'tables', text: tr('Дор хаяж нэг хүснэгт сонгоно уу') };
      const badLimit = limited ? limitError(limit) : null;
      if (badLimit) return { field: 'limit', text: badLimit };
      if ('error' in fuel) return { field: 'fuel', text: fuel.error };
      if (pickingZones && zoneIds.length === 0) return { field: 'zones', text: tr('Дор хаяж нэг геозон сонгоно уу') };
      return null;
    })();
    setError(bad);
    if (bad || 'error' in fuel) return null;
    return {
      tables,
      ...fuel.value,
      scope,
      speed_limit_kmh: limitError(limit) ? 80 : toKmh(Number(limit)),
      geofence_ids: pickingZones ? zoneIds : [],
    };
  };
  const template = (): Omit<TemplateInput, 'name'> | null => {
    if (preset === 'custom') {
      setError({
        field: 'dates',
        text: tr('Загварт тогтсон өдөр хадгалахгүй. «Өчигдөр», «Энэ сар» зэргээс сонгоно уу'),
      });
      return null;
    }
    const s = selection();
    return s && { ...s, period: preset };
  };
  const apply = (t: ReportTemplate): void => {
    setPreset(t.period);
    setDates(presetDates(t.period, new Date()));
    setScope(t.scope);
    setTables(TABLES.filter((k) => t.tables.includes(k)));
    setName(t.name);
    setLimit(String(fromKmh(t.speed_limit_kmh)));
    setLph(String(t.idle_fuel_lph ?? ''));
    setPrice(String(t.fuel_price ?? ''));
    setAllZones(t.geofence_ids.length === 0);
    setZoneIds(t.geofence_ids);
    setError(null);
  };

  const submit = async (e: SyntheticEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    if (busy) return;
    const range = preset === 'custom' ? dates : presetDates(preset, new Date());
    const bad = dateError(range.from, range.to);
    if (bad) {
      setError({ field: 'dates', text: bad });
      return;
    }
    const chosen = selection();
    if (!chosen) return;
    setBusy(true);
    setError(null);
    try {
      onCreated(
        await createRun({
          ...chosen,
          ...(name.trim() === '' ? {} : { name: name.trim() }),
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
      <div className="rep-new__top">
        <h1 className="rep-new__title">{tr('Шинэ тайлан')}</h1>
        <TemplateBar build={template} onApply={apply} onError={onError} />
      </div>

      <fieldset className="ar-sec">
        <legend>{tr('Юу мэдэхийг хүсэж байна вэ?')}</legend>
        <div className="rep-goals">
          {goals.map((g) => (
            <button
              key={g.label}
              type="button"
              className="rep-goal"
              aria-pressed={g === goal}
              onClick={() => {
                setTables(g.tables);
                setOwn(false);
                setError(null);
              }}
            >
              <b>{g.label}</b>
              <span className="nm-muted">{g.hint}</span>
            </button>
          ))}
        </div>
        {limited && (
          <div className="rep-new__option">
            <label className="rep-new__limit">
              {tr('Хязгаар')}
              <input
                className="nm-input nm-num"
                inputMode="numeric"
                maxLength={3}
                aria-invalid={error?.field === 'limit'}
                value={limit}
                onChange={(e) => {
                  setLimit(e.target.value);
                }}
              />
              {tr('{0}-ээс дээш', speedUnit())}
            </label>
            {fieldError('limit')}
          </div>
        )}
        {tables.includes('engine_hours') && (
          <div className="rep-new__option" role="group" aria-labelledby="rep-fuel">
            <span id="rep-fuel">{tr('Сул зогсолтын зардал тооцох (заавал биш)')}</span>
            <label className="rep-new__limit">
              <input
                className="nm-input nm-num"
                inputMode="decimal"
                maxLength={5}
                aria-invalid={error?.field === 'fuel'}
                value={lph}
                onChange={(e) => {
                  setLph(e.target.value);
                  setError((x) => (x?.field === 'fuel' ? null : x));
                }}
              />
              {tr('л/цаг, сул ажиллахад зарцуулах түлш')}
            </label>
            <label className="rep-new__limit">
              <input
                className="nm-input nm-num"
                inputMode="decimal"
                maxLength={8}
                aria-invalid={error?.field === 'fuel'}
                value={price}
                onChange={(e) => {
                  setPrice(e.target.value);
                  setError((x) => (x?.field === 'fuel' ? null : x));
                }}
              />
              {tr('₮/л, түлшний үнэ')}
            </label>
            <span className="nm-field__hint">
              {tr('Норм нь машин бүрд өөр бол бүлгээр нь тусдаа тайлан гаргаж, загвар болгон хадгална уу')}
            </span>
            {fieldError('fuel')}
          </div>
        )}
        {tables.includes('geofence_visits') && (
          <div className="rep-new__option">
            <div className="nm-segmented" role="group" aria-label={tr('Хамрах геозон')}>
              {[true, false].map((all) => (
                <button
                  key={String(all)}
                  type="button"
                  aria-pressed={allZones === all}
                  onClick={() => {
                    setAllZones(all);
                    setZonesError(null);
                  }}
                >
                  {all ? tr('Бүх геозон') : tr('Сонгосон')}
                </button>
              ))}
            </div>
            {pickingZones &&
              (zonesError ? (
                <span className="nm-field__error" role="alert">
                  {zonesError}
                </span>
              ) : (
                <PickList
                  label={tr('Геозон')}
                  options={zones}
                  value={zoneIds}
                  max={500}
                  empty={tr('Геозон үүсгээгүй байна')}
                  onChange={setZoneIds}
                />
              ))}
            {pickingZones && goneZones > 0 && <span className="nm-field__hint">{goneText(goneZones)}</span>}
            {fieldError('zones')}
          </div>
        )}
        <details
          className="rep-own"
          open={own || !goal}
          onToggle={(e) => {
            setOwn(e.currentTarget.open);
          }}
        >
          <summary>
            {tr('Хүснэгтээ өөрөө сонгох')} <span className="nm-muted">{tr('{0} сонгосон', String(tables.length))}</span>
          </summary>
          {TABLE_GROUPS.map((g) => (
            <div key={g.title} className="rep-new__group" role="group" aria-label={g.title}>
              <p className="rep-new__group-title">{g.title}</p>
              <div className="rep-new__tables">
                {g.tables.map((t) => (
                  <div key={t.key} className="rep-new__cell">
                    <label className="rep-new__table">
                      <input
                        type="checkbox"
                        className="nm-check"
                        disabled={tableBlocked(t.key, permissions, modules) !== null}
                        checked={tables.includes(t.key)}
                        onChange={(e) => {
                          setTables(TABLES.filter((k) => (k === t.key ? e.target.checked : tables.includes(k))));
                        }}
                      />
                      <span>
                        {t.label}
                        <span className="nm-muted rep-new__hint">
                          {tableBlocked(t.key, permissions, modules) ?? t.hint}
                        </span>
                      </span>
                    </label>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </details>
        {fieldError('tables')}
      </fieldset>

      <fieldset className="ar-sec">
        <legend>{tr('Хугацаа')}</legend>
        <div className="nm-segmented rep-new__presets" role="group" aria-label={tr('Хугацаа')}>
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
            aria-label={tr('Эхлэх өдөр')}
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
            aria-label={tr('Дуусах өдөр#хугацаа')}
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
        <legend>{tr('Машин#олон')}</legend>
        <div className="nm-segmented" role="group" aria-label={tr('Хамрах машин')}>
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
              {all ? tr('Бүх машин') : tr('Сонгосон машин, бүлэг')}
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
                  label={tr('Бүлэг#олон')}
                  hint={tr('Дэд бүлгийн машин ч орно')}
                  options={groupOptions}
                  value={scope.group_ids}
                  max={200}
                  onChange={(group_ids) => {
                    setScope({ ...scope, group_ids });
                  }}
                />
              )}
              <PickList
                label={tr('Машин#олон')}
                options={lists ? unitOptions : null}
                value={scope.unit_ids}
                max={500}
                onChange={(unit_ids) => {
                  setScope({ ...scope, unit_ids });
                }}
              />
            </div>
          ))}
        {gone > 0 && <span className="nm-field__hint">{goneText(gone)}</span>}
        {fieldError('scope')}
      </fieldset>

      <label className="nm-field rep-new__name">
        <span className="nm-field__label">{tr('Нэр (заавал биш)')}</span>
        <input
          className="nm-input"
          maxLength={100}
          placeholder={tables.length > 0 ? tablesName(tables) : ''}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
      </label>

      <div className="rep-new__foot">
        <button type="submit" className="nm-btn nm-btn--primary nm-btn--lg" disabled={busy}>
          {busy ? tr('Илгээж байна…') : tr('Тайлан гаргах')}
        </button>
        {fieldError('form')}
      </div>
    </form>
  );
}
