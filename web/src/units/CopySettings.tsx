'use client';
// Тохиргоо хуулах (M08): 1) юуг, 2) аль машинд, 3) юу өөрчлөгдөхийг хараад хуулна.
import Link from 'next/link';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { PickList } from '@/alerts/PickList';
import { GeofencesError } from '@/geofences/geofence-api';
import { listSensors, type Sensor } from '@/sensors/sensor-api';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { ListState } from '@/users/ListState';
import {
  copyOptions,
  type CopyOption,
  type CopyResult,
  copySettings,
  getUnit,
  hasTable,
  inGroup,
  labelOf,
  MAX_COPY,
  MAX_SENSOR_ROWS,
  pickedSensors,
  sensorChange,
  sensorOptions,
  valueText,
} from './copy-api';
import { type BriefUnit, buildTree, type Group, listBriefUnits, listGroups } from './groups-api';
import { type FieldDef, loadFieldDefs } from './units-list';

interface Loaded {
  name: string;
  options: CopyOption[];
  sensors: Sensor[];
  defs: FieldDef[];
  units: BriefUnit[];
  groups: Group[];
}
/** Байршил харах эрхгүй бол мэдрэгч харагдахгүй ч бусдыг нь хуулж болно. */
const sensorsOf = (unitId: string): Promise<Sensor[]> =>
  listSensors(unitId).then(
    (r) => r.data,
    (err: unknown) => {
      if (err instanceof GeofencesError && err.status === 403) return [];
      throw err;
    },
  );
/** Урьдчилан харахад зурах мөр: үлдсэнийг тоогоор. */
const SHOWN = 100;

export default function CopySettings({ unitId }: { unitId: string }) {
  const { block, handle } = useSettingsErrors();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const [version, setVersion] = useState(0);
  const [keys, setKeys] = useState<string[]>([]);
  const [calibration, setCalibration] = useState(false);
  const [group, setGroup] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState<'check' | 'copy' | null>(null);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<CopyResult | null>(null);
  const [done, setDone] = useState<number | null>(null);
  const groupId = useId();
  // Үр дүн нь урт маягтын доор (урьдчилан харах) эсвэл дээр (хуулсан) гардаг тул өөрөө харуулна.
  const outcome = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (preview || done !== null) outcome.current?.scrollIntoView({ block: 'nearest' });
  }, [preview, done]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([getUnit(unitId), loadFieldDefs(), listBriefUnits(), listGroups(), sensorsOf(unitId)]).then(
      ([unit, defs, units, groups, sensors]) => {
        if (cancelled) return;
        const options = copyOptions(unit, defs);
        setLoaded({ name: unit.name, options, sensors, defs, units, groups });
        setKeys([...options, ...sensorOptions(sensors)].filter((o) => o.preselect).map((o) => o.key));
        setFailed(null);
      },
      (err: unknown) => {
        if (cancelled) return;
        const status = err instanceof GeofencesError ? err.status : 0;
        const text = handle(err);
        setFailed({
          text: status === 404 ? 'Машин олдсонгүй эсвэл харах эрх танд алга' : text,
          forbidden: status === 403,
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [unitId, version, handle]);

  const candidates = useMemo(
    () => (loaded ? inGroup(loaded.units, loaded.groups, group, unitId) : []),
    [loaded, group, unitId],
  );
  const missing = candidates.filter((u) => !picked.includes(u.id));
  // Сонголт өөрчлөгдвөл өмнөх шалгалт хүчингүй: хуучин жагсаалтаар хуулахгүй.
  const change = (apply: () => void) => {
    apply();
    setPreview(null);
    setDone(null);
    setError('');
  };
  const sensors = pickedSensors(keys, loaded?.sensors ?? []);
  const tables = sensors.some(hasTable);
  const tooMany = sensors.length * picked.length > MAX_SENSOR_ROWS;
  const pick = (key: string, on: boolean) => {
    change(() => {
      setKeys((k) => (on ? [...k, key] : k.filter((x) => x !== key)));
    });
  };
  const run = async (validateOnly: boolean) => {
    setBusy(validateOnly ? 'check' : 'copy');
    setError('');
    try {
      const r = await copySettings(unitId, picked, keys, tables && calibration, validateOnly);
      if (validateOnly) setPreview(r);
      else {
        setDone(r.changed.length);
        setPreview(null);
        setPicked([]);
      }
    } catch (err) {
      setError(handle(err));
    }
    setBusy(null);
  };
  const ready = !block && !failed && loaded !== null;
  const canCheck = keys.length > 0 && picked.length > 0 && !tooMany && busy === null;

  return (
    <div className="unit-form">
      <div className="nm-pagehead">
        <h1>
          <span className="nm-crumbs" aria-label="Зам">
            <Link href="/units">Машинууд</Link>
            <span aria-hidden="true">/</span>
            {loaded && (
              <>
                <Link href={`/units/${unitId}`}>{loaded.name}</Link>
                <span aria-hidden="true">/</span>
              </>
            )}
          </span>{' '}
          Тохиргоо хуулах
        </h1>
      </div>
      <div className="unit-form__wrap">
        {!ready && (
          <div className="unit-form__msg">
            <ListState
              block={block}
              loading={loaded === null}
              failed={failed}
              forbidden="Тохиргоо хуулахад машин тохируулах эрх хэрэгтэй"
              retry={() => {
                setVersion((n) => n + 1);
              }}
            />
          </div>
        )}
        {ready && (
          <div className="unit-form__sheet">
            {done !== null && (
              <div className="nm-notice nm-notice--info uc-done" role="status" ref={outcome}>
                <div>
                  <div className="nm-notice__title">{done} машинд хууллаа</div>
                  <Link href="/units" className="units-page__track">
                    Машинууд руу буцах
                  </Link>
                </div>
              </div>
            )}
            <section className="nm-formsec">
              <div>
                <h2>Юуг хуулах</h2>
                <p>
                  «{loaded.name}» машины хадгалсан утга. Нэр, дугаар, VIN, бүлэг, төхөөрөмж хуулагдахгүй, хоосон
                  талбарыг ч хуулахгүй.
                </p>
              </div>
              <Options list={loaded.options} keys={keys} busy={busy !== null} onPick={pick} />
            </section>
            {loaded.sensors.length > 0 && (
              <section className="nm-formsec">
                <div>
                  <h2>Мэдрэгч</h2>
                  <p>Ижил нэртэй мэдрэгч байвал засна, байхгүй бол нэмнэ. Тухайн машины бусад мэдрэгч хэвээр үлдэнэ.</p>
                </div>
                <div>
                  <Options list={sensorOptions(loaded.sensors)} keys={keys} busy={busy !== null} onPick={pick} />
                  {tables && (
                    <div className="uc-calibration">
                      <label>
                        <input
                          type="checkbox"
                          className="nm-check"
                          checked={calibration}
                          disabled={busy !== null}
                          onChange={(e) => {
                            const on = e.target.checked;
                            change(() => {
                              setCalibration(on);
                            });
                          }}
                        />
                        <span>Тохируулгын хүснэгтийг хамт хуулах</span>
                      </label>
                      <p className="nm-muted">
                        {calibration
                          ? 'Сонгосон машинууд яг ижил сав, ижил мэдрэгчтэй байх ёстой. Тэдний одоогийн хүснэгт солигдоно.'
                          : 'Савны хүснэгт машин бүрд өөр байдаг. Шинэ мэдрэгч нэгжгүй, самбарт харагдахгүй нэмэгдэнэ: хүснэгтийг нь машин бүрд оруулна уу.'}
                      </p>
                    </div>
                  )}
                </div>
              </section>
            )}
            <section className="nm-formsec">
              <div>
                <h2>Аль машинд</h2>
                <p>Нэг удаад {MAX_COPY} хүртэл машин.</p>
              </div>
              <div className="uc-units">
                {loaded.groups.length > 0 && (
                  <div className="nm-field">
                    <label className="nm-field__label" htmlFor={groupId}>
                      Бүлгээр шүүх
                    </label>
                    <select
                      id={groupId}
                      className="nm-select"
                      value={group}
                      onChange={(e) => {
                        setGroup(e.target.value);
                      }}
                    >
                      <option value="">Бүх машин</option>
                      {buildTree(loaded.groups).map(({ group: g, depth }) => (
                        <option key={g.id} value={g.id}>
                          {'\u00a0'.repeat(depth * 3)}
                          {g.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <fieldset className="uc-pick" disabled={busy !== null}>
                  <PickList
                    label="Машин"
                    options={candidates.map((u) => ({
                      id: u.id,
                      name: u.name,
                      note: u.plate_number === u.name ? '' : (u.plate_number ?? ''),
                    }))}
                    value={picked}
                    max={MAX_COPY}
                    empty="Энд өөр машин алга"
                    onChange={(ids) => {
                      change(() => {
                        setPicked(ids);
                      });
                    }}
                  />
                  {tooMany && (
                    <p className="nm-field__error" role="alert">
                      {sensors.length} мэдрэгчийг нэг удаад {Math.floor(MAX_SENSOR_ROWS / sensors.length)} хүртэл машинд
                      хуулна. Машинаа хэсэгчлэн сонгоно уу.
                    </p>
                  )}
                  <div className="uc-pick__acts">
                    <button
                      type="button"
                      className="nm-btn nm-btn--ghost nm-btn--sm"
                      disabled={missing.length === 0 || picked.length >= MAX_COPY}
                      onClick={() => {
                        change(() => {
                          setPicked([...picked, ...missing.map((u) => u.id)].slice(0, MAX_COPY));
                        });
                      }}
                    >
                      Бүгдийг сонгох ({candidates.length})
                    </button>
                    {picked.length > 0 && (
                      <button
                        type="button"
                        className="nm-btn nm-btn--ghost nm-btn--sm"
                        onClick={() => {
                          change(() => {
                            setPicked([]);
                          });
                        }}
                      >
                        Сонголтыг арилгах
                      </button>
                    )}
                  </div>
                </fieldset>
              </div>
            </section>
            {preview && (
              <section className="nm-formsec" aria-live="polite" ref={outcome}>
                <div>
                  <h2>Юу өөрчлөгдөх</h2>
                  <p>
                    {preview.changed.length} машин өөрчлөгдөнө
                    {preview.unchanged > 0 ? `, ${String(preview.unchanged)} нь аль хэдийн ижил` : ''}. Өмнөх утгыг
                    автоматаар буцаахгүй.
                  </p>
                </div>
                <Changes result={preview} loaded={loaded} calibration={tables && calibration} />
              </section>
            )}
          </div>
        )}
      </div>
      <div className="nm-formbar">
        {error !== '' && (
          <span className="nm-field__error unit-form__barmsg" role="alert">
            {error}
          </span>
        )}
        <Link href={`/units/${unitId}`} className="nm-btn nm-btn--secondary">
          Болих
        </Link>
        {preview && preview.changed.length > 0 ? (
          <button
            type="button"
            className="nm-btn nm-btn--primary"
            disabled={busy !== null}
            onClick={() => void run(false)}
          >
            {busy === 'copy' ? 'Хуулж байна…' : `${String(preview.changed.length)} машинд хуулах`}
          </button>
        ) : (
          <button
            type="button"
            className="nm-btn nm-btn--primary"
            disabled={!ready || !canCheck || preview !== null}
            onClick={() => void run(true)}
          >
            {busy === 'check' ? 'Шалгаж байна…' : 'Өөрчлөлтийг харах'}
          </button>
        )}
      </div>
    </div>
  );
}

function Options({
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
  return (
    <ul className="uc-fields">
      {list.map((o) => (
        <li key={o.key}>
          <label className={o.value === null ? 'is-off' : undefined}>
            <input
              type="checkbox"
              className="nm-check"
              checked={keys.includes(o.key)}
              disabled={o.value === null || busy}
              onChange={(e) => {
                onPick(o.key, e.target.checked);
              }}
            />
            <span>{o.label}</span>
            <span className="nm-muted">{o.value ?? 'хоосон'}</span>
          </label>
        </li>
      ))}
    </ul>
  );
}

function Changes({ result, loaded, calibration }: { result: CopyResult; loaded: Loaded; calibration: boolean }) {
  if (result.changed.length === 0) return <p className="nm-muted">Сонгосон машинууд аль хэдийн ижил утгатай.</p>;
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
      {rest > 0 && <p className="nm-muted">Дахиад {rest} машин.</p>}
    </div>
  );
}
