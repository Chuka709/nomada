'use client';
// Машины хуудсан дахь «GPS төхөөрөмж»: юу суурилуулсан, холбогдсон эсэх, солих ба салгах, өмнөх төхөөрөмжүүд.
import { t } from '@/i18n/t';
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { GeofencesError } from '@/geofences/geofence-api';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { dateTime } from '@/reports/report-format';
import { Confirm } from '@/ui/dialogs';
import { ListState } from '@/users/ListState';
import DeviceSetup from './DeviceSetup';
import DeviceDialog, { type DeviceEditing } from './DeviceDialog';
import {
  ago,
  type Device,
  type DeviceList,
  getState,
  linkOf,
  listDevices,
  modelName,
  removeDevice,
} from './device-api';
import { type DeviceModel, listDeviceModels } from './import-api';
import type { UnitState } from './unit-state';

/** Шинэ төхөөрөмж холбогдохыг хүлээх хооронд. */
const WAIT_POLL_MS = 10_000;

export default function UnitDevice({ unitId }: { unitId: string }) {
  const { block, handle } = useSettingsErrors();
  const [list, setList] = useState<DeviceList | null>(null);
  const [models, setModels] = useState<DeviceModel[]>([]);
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const [version, setVersion] = useState(0);
  const [state, setState] = useState<{ value: UnitState; at: number } | null>(null);
  const [editing, setEditing] = useState<DeviceEditing | null>(null);
  const [removing, setRemoving] = useState<Device | null>(null);
  /** Хуудсыг нээснээс хойш өөр хүн суурилуулсан (409), салгасан (404) бол юу хийхийг хэлнэ. */
  const explain = (err: unknown): string => {
    const text = handle(err);
    const stale = err instanceof GeofencesError && (err.status === 404 || /replace/.test(err.message));
    return stale ? t('Төхөөрөмж энэ хооронд өөрчлөгдсөн байна. Хуудсыг дахин ачаална уу') : text;
  };
  const reload = useCallback(() => {
    setVersion((n) => n + 1);
  }, []);

  useEffect(() => {
    let gone = false;
    Promise.all([listDevices(unitId), listDeviceModels()]).then(
      ([devices, known]) => {
        if (gone) return;
        setList(devices);
        setModels(known);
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

  const device = list?.data.find((d) => d.removed_at === null) ?? null;
  const past = list?.data.filter((d) => d.removed_at !== null) ?? [];
  const deviceId = device?.id;
  const link = state && device ? linkOf(state.value, device) : null;
  const waiting = link?.kind === 'waiting';

  // Холболтын мэдээлэл туслах чанартай: авч чадахгүй бол мөрийг нь харуулахгүй.
  useEffect(() => {
    if (!deviceId) return;
    let gone = false;
    const read = (): void => {
      if (document.hidden) return;
      getState(unitId).then(
        (value) => {
          if (!gone) setState(value && { value, at: Date.now() });
        },
        () => undefined,
      );
    };
    read();
    const timer = waiting ? setInterval(read, WAIT_POLL_MS) : undefined;
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [unitId, deviceId, waiting]);

  if (block || failed || !list) {
    return (
      <ListState
        block={block}
        loading={!list}
        failed={failed}
        forbidden={t('Төхөөрөмжийг машин тохируулах эрхтэй хүн харна')}
        retry={reload}
      />
    );
  }
  const day = (iso: string): string => dateTime(Date.parse(iso), list.timezone).slice(0, 10);
  const sim = device ? [device.sim_phone, device.sim_operator].filter(Boolean).join(', ') : '';

  return (
    <div className="unit-device">
      {device ? (
        <>
          <dl className="nm-dl">
            <dt>{t('Загвар')}</dt>
            <dd>{modelName(device, models)}</dd>
            <dt>IMEI</dt>
            <dd>{device.device_identifier}</dd>
            <dt>SIM</dt>
            <dd>
              {sim || (device.sim_iccid ? '' : t('Бүртгээгүй'))}
              {device.sim_iccid && <span className="unit-device__sub">ICCID {device.sim_iccid}</span>}
            </dd>
            <dt>{t('Суурилуулсан')}</dt>
            <dd>{day(device.installed_at)}</dd>
            {link && state && (
              <>
                <dt>{t('Холболт')}</dt>
                <dd role="status">
                  {link.kind === 'waiting' ? (
                    <>
                      {t('Мэдээлэл ирээгүй')}
                      <span className="unit-device__sub">
                        {t('Тэжээл, SIM-ийн дата, серверийн хаяг ба портыг шалгана уу. Холбогдмогц энд харагдана.')}
                      </span>
                    </>
                  ) : (
                    t(
                      '{0}, сүүлд {1}',
                      link.kind === 'online' ? t('Холбогдсон') : t('Холболтгүй'),
                      ago(link.lastMs, state.at),
                    )
                  )}
                </dd>
              </>
            )}
          </dl>
          {device.model_id && (
            <DeviceSetup
              key={`${device.id}-${waiting ? 'waiting' : 'seen'}`}
              modelId={device.model_id}
              open={waiting}
              onError={handle}
            />
          )}
          <div className="unit-form__retire">
            <button
              type="button"
              className="nm-btn nm-btn--secondary"
              onClick={() => {
                setEditing({ what: 'replace', device });
              }}
            >
              {t('Солих')}
            </button>
            <button
              type="button"
              className="nm-btn nm-btn--secondary"
              onClick={() => {
                setEditing({ what: 'edit', device });
              }}
            >
              {t('Загвар, SIM засах')}
            </button>
            <button
              type="button"
              className="nm-btn nm-btn--secondary"
              onClick={() => {
                setRemoving(device);
              }}
            >
              {t('Салгах')}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="unit-device__none">{t('Төхөөрөмж суурилуулаагүй тул байршил, зам бүртгэгдэхгүй.')}</p>
          <div className="unit-form__retire">
            <button
              type="button"
              className="nm-btn nm-btn--secondary"
              onClick={() => {
                setEditing({ what: 'install' });
              }}
            >
              {t('Төхөөрөмж суурилуулах')}
            </button>
          </div>
        </>
      )}
      {past.length > 0 && (
        <details className="unit-device__past">
          <summary>{t('Өмнөх төхөөрөмж ({0})', past.length)}</summary>
          <ul>
            {past.map((d) => (
              <li key={d.id}>
                <span className="nm-num">{d.device_identifier}</span>
                <span>{modelName(d, models)}</span>
                <span className="nm-num">
                  {day(d.installed_at)} – {day(d.removed_at ?? '')}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {editing && (
        <DeviceDialog
          unitId={unitId}
          editing={editing}
          models={models}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
          onClose={() => {
            setEditing(null);
          }}
          onError={explain}
        />
      )}
      {removing &&
        createPortal(
          <Confirm
            title={t('Төхөөрөмжийг салгах уу?')}
            text={t(
              '{0} энэ машинд мэдээлэл илгээхээ болино. Замын түүх хэвээр үлдэнэ. Машин бүртгэлтэй хэвээр тул сарын төлбөр өөрчлөгдөхгүй.',
              removing.device_identifier,
            )}
            action={t('Салгах')}
            run={() => removeDevice(unitId, removing.id)}
            onDone={() => {
              setRemoving(null);
              reload();
            }}
            onClose={() => {
              setRemoving(null);
            }}
            onError={explain}
          />,
          document.body,
        )}
    </div>
  );
}
