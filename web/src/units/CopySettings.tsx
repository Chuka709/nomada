'use client';
// Тохиргоо хуулах (M08): 1) юуг, 2) аль машинд, 3) юу өөрчлөгдөхийг хараад хуулна.
import { t as tr } from '@/i18n/t';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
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
  MAX_COPY,
  MAX_SENSOR_ROWS,
  pickedSensors,
  sensorOptions,
} from './copy-api';
import { Changes, Options, UnitPicker } from './copy-parts';
import { type BriefUnit, type Group, listBriefUnits, listGroups } from './groups-api';
import SaveTemplate from './SaveTemplate';
import type { UnitTemplate } from './templates-api';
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

export default function CopySettings({ unitId }: { unitId: string }) {
  const { block, handle } = useSettingsErrors();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const [version, setVersion] = useState(0);
  const [keys, setKeys] = useState<string[]>([]);
  const [calibration, setCalibration] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState<'check' | 'copy' | null>(null);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<CopyResult | null>(null);
  const [done, setDone] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedAs, setSavedAs] = useState<UnitTemplate | null>(null);
  // Үр дүн нь урт маягтын доор (урьдчилан харах) эсвэл дээр (хуулсан) гардаг тул өөрөө харуулна.
  const outcome = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (preview || done !== null || savedAs) outcome.current?.scrollIntoView({ block: 'nearest' });
  }, [preview, done, savedAs]);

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
          text: status === 404 ? tr('Машин олдсонгүй эсвэл харах эрх танд алга') : text,
          forbidden: status === 403,
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [unitId, version, handle]);

  // Сонголт өөрчлөгдвөл өмнөх шалгалт хүчингүй: хуучин жагсаалтаар хуулахгүй.
  const change = (apply: () => void) => {
    apply();
    setPreview(null);
    setDone(null);
    setSavedAs(null);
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
          <span className="nm-crumbs" aria-label={tr('Зам#хуудас')}>
            <Link href="/units">{tr('Машинууд')}</Link>
            <span aria-hidden="true">/</span>
            {loaded && (
              <>
                <Link href={`/units/${unitId}`}>{loaded.name}</Link>
                <span aria-hidden="true">/</span>
              </>
            )}
          </span>{' '}
          {tr('Тохиргоо хуулах')}
        </h1>
      </div>
      <div className="unit-form__wrap">
        {!ready && (
          <div className="unit-form__msg">
            <ListState
              block={block}
              loading={loaded === null}
              failed={failed}
              forbidden={tr('Тохиргоо хуулахад машин тохируулах эрх хэрэгтэй')}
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
                  <div className="nm-notice__title">{tr('{0} машинд хууллаа', done)}</div>
                  <Link href="/units" className="units-page__track">
                    {tr('Машинууд руу буцах')}
                  </Link>
                </div>
              </div>
            )}
            {savedAs && (
              <div className="nm-notice nm-notice--info uc-done" role="status" ref={outcome}>
                <div>
                  <div className="nm-notice__title">{tr('«{0}» загварт хадгаллаа', savedAs.name)}</div>
                  <Link href={`/settings/unit-templates/${savedAs.id}`} className="units-page__track">
                    {tr('Машинуудад хэрэглэх')}
                  </Link>
                </div>
              </div>
            )}
            <section className="nm-formsec">
              <div>
                <h2>{tr('Юуг хуулах')}</h2>
                <p>
                  {tr(
                    '«{0}» машины хадгалсан утга. Нэр, дугаар, VIN, бүлэг, төхөөрөмж хуулагдахгүй, хоосон талбарыг ч хуулахгүй.',
                    loaded.name,
                  )}
                </p>
              </div>
              <Options list={loaded.options} keys={keys} busy={busy !== null} onPick={pick} />
            </section>
            {loaded.sensors.length > 0 && (
              <section className="nm-formsec">
                <div>
                  <h2>{tr('Мэдрэгч#олон')}</h2>
                  <p>
                    {tr(
                      'Ижил нэртэй мэдрэгч байвал засна, байхгүй бол нэмнэ. Тухайн машины бусад мэдрэгч хэвээр үлдэнэ.',
                    )}
                  </p>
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
                        <span>{tr('Тохируулгын хүснэгтийг хамт хуулах')}</span>
                      </label>
                      <p className="nm-muted">
                        {calibration
                          ? tr(
                              'Сонгосон машинууд яг ижил сав, ижил мэдрэгчтэй байх ёстой. Тэдний одоогийн хүснэгт солигдоно.',
                            )
                          : tr(
                              'Савны хүснэгт машин бүрд өөр байдаг. Шинэ мэдрэгч нэгжгүй, самбарт харагдахгүй нэмэгдэнэ: хүснэгтийг нь машин бүрд оруулна уу.',
                            )}
                      </p>
                    </div>
                  )}
                </div>
              </section>
            )}
            <section className="nm-formsec">
              <div>
                <h2>{tr('Аль машинд')}</h2>
                <p>{tr('Нэг удаад {0} хүртэл машин.', MAX_COPY)}</p>
              </div>
              <UnitPicker
                units={loaded.units.filter((u) => u.id !== unitId)}
                groups={loaded.groups}
                sensors={sensors.length}
                picked={picked}
                busy={busy !== null}
                onChange={(ids) => {
                  change(() => {
                    setPicked(ids);
                  });
                }}
              />
            </section>
            {preview && (
              <section className="nm-formsec" aria-live="polite" ref={outcome}>
                <div>
                  <h2>{tr('Юу өөрчлөгдөх')}</h2>
                  <p>
                    {tr(
                      '{0} машин өөрчлөгдөнө{1}. Өмнөх утгыг автоматаар буцаахгүй.',
                      preview.changed.length,
                      preview.unchanged > 0 ? tr(', {0} нь аль хэдийн ижил', String(preview.unchanged)) : '',
                    )}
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
        <Link href={`/units/${unitId}/edit`} className="nm-btn nm-btn--secondary">
          {tr('Болих')}
        </Link>
        <button
          type="button"
          className="nm-btn nm-btn--secondary"
          disabled={!ready || keys.length === 0 || busy !== null}
          onClick={() => {
            setSaving(true);
          }}
        >
          {tr('Загвар болгож хадгалах')}
        </button>
        {preview && preview.changed.length > 0 ? (
          <button
            type="button"
            className="nm-btn nm-btn--primary"
            disabled={busy !== null}
            onClick={() => void run(false)}
          >
            {busy === 'copy' ? tr('Хуулж байна…') : tr('{0} машинд хуулах', String(preview.changed.length))}
          </button>
        ) : (
          <button
            type="button"
            className="nm-btn nm-btn--primary"
            disabled={!ready || !canCheck || preview !== null}
            onClick={() => void run(true)}
          >
            {busy === 'check' ? tr('Шалгаж байна…') : tr('Өөрчлөлтийг харах')}
          </button>
        )}
      </div>
      {saving && loaded && (
        <SaveTemplate
          unitId={unitId}
          keys={keys}
          calibration={tables && calibration}
          defs={loaded.defs}
          sensors={loaded.sensors}
          onClose={() => {
            setSaving(false);
          }}
          onError={handle}
          onDone={(t) => {
            setSaving(false);
            setPreview(null);
            setDone(null);
            setSavedAs(t);
          }}
        />
      )}
    </div>
  );
}
