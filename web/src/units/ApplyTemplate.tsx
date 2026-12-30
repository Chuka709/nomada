'use client';
// Загварыг машинуудад хэрэглэх (M08): агуулга, машин сонгох (хуучин хувилбартай нь сонгоотой), өөрчлөлтийг хараад хэрэглэнэ.
import { t as tr } from '@/i18n/t';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { GeofencesError } from '@/geofences/geofence-api';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { ListState } from '@/users/ListState';
import { type CopyResult, MAX_COPY, MAX_SENSOR_ROWS } from './copy-api';
import { Changes, UnitPicker } from './copy-parts';
import { type BriefUnit, type Group, listBriefUnits, listGroups } from './groups-api';
import { applyTemplate, contentOptions, getTemplate, type UnitTemplateDetail } from './templates-api';
import { type FieldDef, loadFieldDefs } from './units-list';

interface Loaded {
  template: UnitTemplateDetail;
  defs: FieldDef[];
  units: BriefUnit[];
  groups: Group[];
}
const LIST = '/settings/unit-templates';

export default function ApplyTemplate({ templateId }: { templateId: string }) {
  const { block, handle } = useSettingsErrors();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const [round, setRound] = useState(0);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState<'check' | 'apply' | null>(null);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<CopyResult | null>(null);
  const [done, setDone] = useState<number | null>(null);
  const outcome = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (preview || done !== null) outcome.current?.scrollIntoView({ block: 'nearest' });
  }, [preview, done]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([getTemplate(templateId), loadFieldDefs(), listBriefUnits(), listGroups()]).then(
      ([template, defs, units, groups]) => {
        if (cancelled) return;
        const old = new Set(template.units.filter((u) => u.version < template.version).map((u) => u.unit_id));
        const outdated = units.filter((u) => old.has(u.id));
        // Хуучин хувилбартай нь жагсаалтын эхэнд, сонгоотой.
        setLoaded({ template, defs, units: [...outdated, ...units.filter((u) => !old.has(u.id))], groups });
        setPicked(outdated.map((u) => u.id).slice(0, MAX_COPY));
        setPreview(null);
        setFailed(null);
      },
      (err: unknown) => {
        if (cancelled) return;
        const status = err instanceof GeofencesError ? err.status : 0;
        const text = handle(err);
        setFailed({
          text: status === 404 ? tr('Загвар олдсонгүй. Устгасан байж магадгүй') : text,
          forbidden: status === 403,
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [templateId, round, handle]);

  const t = loaded?.template;
  const options = useMemo(() => (loaded ? contentOptions(loaded.template.content, loaded.defs) : []), [loaded]);
  const versions = useMemo(() => new Map(t?.units.map((u) => [u.unit_id, u.version])), [t]);
  const sensors = t?.content.sensors ?? [];
  const run = async (validateOnly: boolean) => {
    if (!t) return;
    setBusy(validateOnly ? 'check' : 'apply');
    setError('');
    try {
      const r = await applyTemplate(t, picked, validateOnly);
      if (validateOnly) setPreview(r);
      else {
        setDone(picked.length);
        setRound((n) => n + 1);
      }
    } catch (err) {
      setError(handle(err));
      // Өөр хүн загварыг өөрчилсөн: шинэ агуулгыг нь харуулж байж дахин шалгуулна.
      if (err instanceof GeofencesError && err.status === 409) setRound((n) => n + 1);
    }
    setBusy(null);
  };
  const ready = !block && !failed && loaded !== null;
  const canCheck = picked.length > 0 && sensors.length * picked.length <= MAX_SENSOR_ROWS && busy === null;

  return (
    <div className="unit-form">
      <div className="nm-pagehead">
        <h1>
          <span className="nm-crumbs" aria-label={tr('Зам#хуудас')}>
            <Link href={LIST}>{tr('Тохиргооны загвар')}</Link>
            <span aria-hidden="true">/</span>
          </span>{' '}
          {t?.name ?? tr('Загвар#тохиргоо')}
        </h1>
      </div>
      <div className="unit-form__wrap">
        {!ready && (
          <div className="unit-form__msg">
            <ListState
              block={block}
              loading={loaded === null}
              failed={failed}
              forbidden={tr('Загвар хэрэглэхэд машин тохируулах эрх хэрэгтэй')}
              retry={() => {
                setRound((n) => n + 1);
              }}
            />
          </div>
        )}
        {ready && (
          <div className="unit-form__sheet">
            {done !== null && (
              <div className="nm-notice nm-notice--info uc-done" role="status" ref={outcome}>
                <div>
                  <div className="nm-notice__title">{tr('{0} машинд хэрэглэлээ', done)}</div>
                  <Link href={LIST} className="units-page__track">
                    {tr('Загварууд руу буцах')}
                  </Link>
                </div>
              </div>
            )}
            <section className="nm-formsec">
              <div>
                <h2>{tr('Загварын агуулга')}</h2>
                <p>
                  {tr(
                    'Өөрчлөх бол зөв тохируулсан машины «Тохиргоо хуулах» хуудаснаас энэ загварыг шинэчилнэ. Машины бусад тохиргоо хэвээр үлдэнэ.',
                  )}
                </p>
              </div>
              <dl className="ut-content">
                {options.map((o) => (
                  <div key={o.key}>
                    <dt>{o.label}</dt>
                    <dd>{o.value}</dd>
                  </div>
                ))}
              </dl>
            </section>
            <section className="nm-formsec">
              <div>
                <h2>{tr('Аль машинд')}</h2>
                <p>
                  {tr(
                    'Нэг удаад {0} хүртэл машин.{1}',
                    MAX_COPY,
                    loaded.template.units_outdated > 0 && tr(' Хуучин хувилбартай машинуудыг сонгосон байна.'),
                  )}
                </p>
              </div>
              <UnitPicker
                units={loaded.units}
                groups={loaded.groups}
                sensors={sensors.length}
                picked={picked}
                busy={busy !== null}
                noteOf={(id) => {
                  const v = versions.get(id);
                  if (v === undefined) return '';
                  return v < loaded.template.version ? tr('хуучин хувилбартай') : tr('хэрэглэсэн');
                }}
                onChange={(ids) => {
                  setPicked(ids);
                  setPreview(null);
                  setDone(null);
                  setError('');
                }}
              />
            </section>
            {preview && (
              <section className="nm-formsec" aria-live="polite" ref={outcome}>
                <div>
                  <h2>{tr('Юу өөрчлөгдөх')}</h2>
                  <p>
                    {preview.changed.length === 0
                      ? tr('Хэрэглэвэл зөвхөн загварын шинэ хувилбартай гэж тэмдэглэнэ.')
                      : tr(
                          '{0} машин өөрчлөгдөнө{1}. Өмнөх утгыг автоматаар буцаахгүй.',
                          String(preview.changed.length),
                          preview.unchanged > 0 ? tr(', {0} нь аль хэдийн ижил', String(preview.unchanged)) : '',
                        )}
                  </p>
                </div>
                <Changes
                  result={preview}
                  loaded={{ options, sensors, defs: loaded.defs }}
                  calibration={loaded.template.content.sensor_calibration}
                />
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
        <Link href={LIST} className="nm-btn nm-btn--secondary">
          {tr('Болих')}
        </Link>
        {preview ? (
          <button
            type="button"
            className="nm-btn nm-btn--primary"
            disabled={busy !== null}
            onClick={() => void run(false)}
          >
            {busy === 'apply' ? tr('Хэрэглэж байна…') : tr('{0} машинд хэрэглэх', String(picked.length))}
          </button>
        ) : (
          <button
            type="button"
            className="nm-btn nm-btn--primary"
            disabled={!ready || !canCheck}
            onClick={() => void run(true)}
          >
            {busy === 'check' ? tr('Шалгаж байна…') : tr('Өөрчлөлтийг харах')}
          </button>
        )}
      </div>
    </div>
  );
}
