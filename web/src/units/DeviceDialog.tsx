'use client';
// Төхөөрөмж суурилуулах, солих, мэдээллийг нь засах цонх. Машины маягт дотроос нээгддэг тул submit-ийг гадагш гаргахгүй.
import { t } from '@/i18n/t';
import { type ReactNode, useState } from 'react';
import { createPortal } from 'react-dom';
import { Dialog } from '@/ui/dialogs';
import { sentence } from '@/ui/check-rows';
import { Field } from '@/ui/fields';
import {
  type Device,
  type DeviceErrors,
  type DeviceValues,
  EMPTY_DEVICE,
  fromDevice,
  installDevice,
  suspiciousImei,
  toInstall,
  toUpdate,
  updateDevice,
} from './device-api';
import type { DeviceModel } from './import-api';

export type DeviceEditing = { what: 'install' } | { what: 'replace' | 'edit'; device: Device };

export default function DeviceDialog({
  unitId,
  editing,
  models,
  onSaved,
  onClose,
  onError,
}: {
  unitId: string;
  editing: DeviceEditing;
  models: readonly DeviceModel[];
  onSaved: () => void;
  onClose: () => void;
  onError: (err: unknown) => string;
}) {
  const old = editing.what === 'install' ? null : editing.device;
  const edit = editing.what === 'edit';
  const [v, setV] = useState<DeviceValues>(edit && old ? fromDevice(old) : EMPTY_DEVICE);
  const [errors, setErrors] = useState<DeviceErrors>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (patch: Partial<DeviceValues>): void => {
    setV((prev) => ({ ...prev, ...patch }));
    setErrors((prev) => ({ ...prev, ...Object.fromEntries(Object.keys(patch).map((k) => [k, undefined])) }));
  };
  const submit = async (): Promise<void> => {
    if (busy) return;
    const p = edit && old ? toUpdate(v, old, models) : toInstall(v, old);
    if (!p.ok) {
      setErrors(p.errors);
      return;
    }
    if (Object.keys(p.body).length === 0) {
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (edit && old) await updateDevice(unitId, old.id, p.body);
      else await installDevice(unitId, p.body, old !== null);
      onSaved();
    } catch (err) {
      setError(sentence(onError(err)));
      setBusy(false);
    }
  };

  // Засахад зөвхөн ижил протоколын загвар: өөр протокол бол өөр төхөөрөмж, солино.
  const choices = edit && old ? models.filter((m) => m.protocol === old.protocol) : models;
  const vendors = [...new Set(choices.map((m) => m.vendor))];
  const chosen = models.find((m) => m.id === v.model);
  const text = (k: 'imei' | 'phone' | 'iccid' | 'operator', max: number, numeric = false) =>
    function Input(id: string, bad: boolean): ReactNode {
      return (
        <input
          id={id}
          className={k === 'operator' ? 'nm-input' : 'nm-input nm-num'}
          value={v[k]}
          maxLength={max}
          inputMode={numeric ? 'numeric' : undefined}
          autoComplete="off"
          autoFocus={k === 'imei'}
          aria-invalid={bad}
          onChange={(e) => {
            set({ [k]: e.target.value });
          }}
        />
      );
    };
  const title = edit ? t('Төхөөрөмжийн мэдээлэл') : old ? t('Төхөөрөмж солих') : t('Төхөөрөмж суурилуулах');

  return createPortal(
    <Dialog title={title} onClose={onClose}>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          // Portal ч React-ийн event-ийг машины маягт руу дамжуулна.
          e.stopPropagation();
          void submit();
        }}
      >
        <div className="nm-dialog__body">
          {editing.what === 'replace' && (
            <p className="nm-muted">
              {t(
                '{0} салж, шинэ төхөөрөмж оронд нь орно. Машины замын түүх хэвээр үлдэнэ.',
                editing.device.device_identifier,
              )}
            </p>
          )}
          {edit && old && (
            <p className="nm-muted">
              {t('IMEI {0}. Өөр төхөөрөмж тавьсан бол «Солих»-ыг ашиглана.', old.device_identifier)}
            </p>
          )}
          <div className="uf-dialog__fields">
            {!edit && (
              <Field
                label="IMEI"
                error={errors.imei}
                hint={
                  suspiciousImei(v.imei)
                    ? t('Шалгах орон таарахгүй байна: төхөөрөмжийн шошготой дахин тулгана уу')
                    : t('Төхөөрөмжийн шошгон дээрх 15 оронтой дугаар')
                }
              >
                {text('imei', 40)}
              </Field>
            )}
            <Field
              label={t('Загвар')}
              error={errors.model}
              hint={
                chosen
                  ? t('Төхөөрөмжийн тохиргоонд {0} портыг оруулна ({1})', String(chosen.port), chosen.protocol)
                  : undefined
              }
            >
              {(id, bad) => (
                <select
                  id={id}
                  className="nm-select"
                  value={v.model}
                  aria-invalid={bad}
                  onChange={(e) => {
                    set({ model: e.target.value });
                  }}
                >
                  {/* Сангаас хасагдсан, эсвэл загваргүй бүртгэсэн төхөөрөмжийн утгыг алдахгүй. */}
                  {!(edit && choices.some((m) => m.id === old?.model_id)) && (
                    <option value={edit ? (old?.model_id ?? '') : ''}>
                      {edit && old ? (old.model ?? t('Тодорхойгүй')) : t('Сонгоно уу')}
                    </option>
                  )}
                  {vendors.map((vendor) => (
                    <optgroup key={vendor} label={vendor}>
                      {choices
                        .filter((m) => m.vendor === vendor)
                        .map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                    </optgroup>
                  ))}
                </select>
              )}
            </Field>
            <div className="nm-formgrid">
              <Field label={t('SIM-ийн дугаар')} optional error={errors.phone}>
                {text('phone', 24, true)}
              </Field>
              <Field label={t('Оператор')} optional error={errors.operator}>
                {text('operator', 50)}
              </Field>
              <Field
                label={t('SIM-ийн ICCID')}
                optional
                wide
                error={errors.iccid}
                hint={t('SIM карт дээрх 89-өөр эхэлсэн урт дугаар')}
              >
                {text('iccid', 32, true)}
              </Field>
            </div>
            {editing.what === 'replace' && (old?.sim_phone ?? old?.sim_iccid ?? old?.sim_operator) && (
              <button
                type="button"
                className="nm-btn nm-btn--secondary nm-btn--sm unit-device__sim"
                onClick={() => {
                  const { phone, iccid, operator } = fromDevice(editing.device);
                  set({ phone, iccid, operator });
                }}
              >
                {t('Хуучин SIM-ийг шилжүүлсэн')}
              </button>
            )}
          </div>
          {error && (
            <p className="uf-dialog__error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="nm-dialog__footer">
          <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
            {t('Болих')}
          </button>
          <button type="submit" className="nm-btn nm-btn--primary" disabled={busy}>
            {busy ? t('Хадгалж байна…') : edit ? t('Хадгалах') : old ? t('Солих') : t('Суурилуулах')}
          </button>
        </div>
      </form>
    </Dialog>,
    document.body,
  );
}
