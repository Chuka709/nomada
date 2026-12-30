'use client';
// Сонгосон тохиргоог загвар болгож хадгалах: шинэ нэрээр эсвэл одоо байгаагийн агуулгыг солино (M08).
import { t as tr } from '@/i18n/t';
import { type SyntheticEvent, useEffect, useId, useState } from 'react';
import type { Sensor } from '@/sensors/sensor-api';
import { useModal } from '@/ui/use-modal';
import { droppedFrom, listTemplates, saveTemplate, type UnitTemplate } from './templates-api';
import type { FieldDef } from './units-list';

export default function SaveTemplate({
  unitId,
  keys,
  calibration,
  defs,
  sensors,
  onClose,
  onDone,
  onError,
}: {
  unitId: string;
  keys: readonly string[];
  calibration: boolean;
  defs: readonly FieldDef[];
  sensors: readonly Sensor[];
  onClose: () => void;
  onDone: (t: UnitTemplate) => void;
  onError: (err: unknown) => string;
}) {
  const ref = useModal(onClose);
  const id = useId();
  const [list, setList] = useState<UnitTemplate[] | null>(null);
  const [target, setTarget] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let cancelled = false;
    listTemplates().then(
      (l) => {
        if (!cancelled) setList(l);
      },
      (err: unknown) => {
        if (!cancelled) setError(onError(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [onError]);

  const into = list?.find((t) => t.id === target);
  const dropped = into ? droppedFrom(into.content, keys, sensors, defs) : [];
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!into && n === '') {
      setError(tr('Загварын нэр оруулна уу'));
      return;
    }
    setBusy(true);
    setError('');
    saveTemplate(into ?? n, unitId, keys, calibration).then(onDone, (err: unknown) => {
      setError(onError(err));
      setBusy(false);
    });
  };
  return (
    <dialog ref={ref} className="nm-dialog uf-dialog" aria-labelledby={`${id}-t`}>
      <form onSubmit={submit} noValidate>
        <div className="nm-dialog__body">
          <h2 className="nm-dialog__title" id={`${id}-t`}>
            {tr('Загвар болгож хадгалах')}
          </h2>
          <p className="nm-muted">
            {tr(
              'Сонгосон {0} тохиргооны одоогийн утгыг хадгална. Энэ машин дараа өөрчлөгдөхөд загвар хэвээр үлдэнэ.',
              keys.length,
            )}
          </p>
          <div className="uf-dialog__fields">
            {list !== null && list.length > 0 && (
              <label className="nm-field">
                <span className="nm-field__label">{tr('Хаана')}</span>
                <select
                  className="nm-select"
                  value={target}
                  onChange={(e) => {
                    setTarget(e.target.value);
                    setError('');
                  }}
                >
                  <option value="">{tr('Шинэ загвар')}</option>
                  {list.map((t) => (
                    <option key={t.id} value={t.id}>
                      {tr('«{0}» загварыг шинэчлэх', t.name)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {into ? (
              <div>
                <p className="ut-note">
                  {tr(
                    'Загварын агуулга одоогийн сонголтоор бүрэн солигдоно.{0}',
                    into.units_total > 0 && tr(' Хэрэглэсэн машинуудад өөрөө тарахгүй, дараа нь та тараана.'),
                  )}
                </p>
                {dropped.length > 0 && (
                  <p className="ut-note ut-note--warn">{tr('Загвараас хасагдана: {0}.', dropped.join(', '))}</p>
                )}
              </div>
            ) : (
              <label className="nm-field">
                <span className="nm-field__label">{tr('Нэр')}</span>
                <input
                  className="nm-input"
                  value={name}
                  maxLength={100}
                  autoFocus
                  placeholder={tr('Жишээ нь: Howo 25 тн')}
                  onChange={(e) => {
                    setName(e.target.value);
                  }}
                />
              </label>
            )}
          </div>
          {error !== '' && (
            <p className="uf-dialog__error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="nm-dialog__footer">
          <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
            {tr('Болих')}
          </button>
          <button type="submit" className="nm-btn nm-btn--primary" disabled={busy || list === null}>
            {busy ? tr('Хадгалж байна…') : into ? tr('Загварыг шинэчлэх') : tr('Хадгалах')}
          </button>
        </div>
      </form>
    </dialog>
  );
}
