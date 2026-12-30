'use client';
// Машины хуудас: төхөөрөмжийг Nomada руу чиглүүлэх SMS командууд. Хуулж авна; эндээс юу ч илгээхгүй.
import { t } from '@/i18n/t';
import { useEffect, useId, useState } from 'react';
import { type DeviceSetup as Setup, getDeviceSetup, readyCommand, stepTitle, validApn } from './setup-text';

export default function DeviceSetup({
  modelId,
  open,
  onError,
}: {
  modelId: string;
  /** Төхөөрөмж холбогдоогүй байхад дэлгээстэй. */
  open: boolean;
  onError: (err: unknown) => string;
}) {
  const [shown, setShown] = useState(open);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [apn, setApn] = useState('');
  const [copied, setCopied] = useState<{ key: string; ok: boolean } | null>(null);
  const apnId = useId();
  useEffect(() => {
    if (!shown || setup || failed) return;
    let gone = false;
    getDeviceSetup(modelId).then(
      (v) => {
        if (!gone) setSetup(v);
      },
      (err: unknown) => {
        if (!gone) setFailed(onError(err));
      },
    );
    return () => {
      gone = true;
    };
  }, [shown, setup, failed, modelId, onError]);

  const copy = (key: string, text: string): void => {
    navigator.clipboard.writeText(text).then(
      () => {
        setCopied({ key, ok: true });
      },
      () => {
        setCopied({ key, ok: false });
      },
    );
  };
  const wrongApn = apn.trim() !== '' && !validApn(apn);
  const address = setup && (setup.server.host ?? setup.server.ip);

  return (
    <details
      className="unit-setup"
      open={shown}
      onToggle={(e) => {
        setShown(e.currentTarget.open);
      }}
    >
      <summary>{t('Төхөөрөмжийг тохируулах заавар')}</summary>
      {failed ? (
        <p role="alert">
          {failed}{' '}
          <button
            type="button"
            className="nm-btn nm-btn--ghost nm-btn--sm"
            onClick={() => {
              setFailed(null);
            }}
          >
            {t('Дахин оролдох')}
          </button>
        </p>
      ) : !setup ? (
        <p role="status">{t('Уншиж байна…')}</p>
      ) : (
        <>
          <dl className="nm-dl">
            <dt>{t('Серверийн хаяг')}</dt>
            <dd>{address ? <code>{address}</code> : t('Тохируулаагүй байна. Nomada-гийн дэмжлэгт хандана уу')}</dd>
            {setup.server.host && setup.server.ip && (
              <>
                <dt>{t('IP хаяг')}</dt>
                <dd>
                  <code>{setup.server.ip}</code>
                </dd>
              </>
            )}
            <dt>{t('Порт')}</dt>
            <dd>
              <code>{setup.server.port}</code> (TCP)
            </dd>
          </dl>
          {setup.steps.length === 0 ? (
            <p>
              {t(
                '{0} загварын командыг хараахан оруулаагүй. Дээрх хаяг, портыг үйлдвэрлэгчийн зааврын дагуу бичнэ үү.',
                setup.model,
              )}
            </p>
          ) : (
            <>
              <p>
                {t(
                  'Командуудыг төхөөрөмж дэх SIM-ийн дугаар руу дарааллаар нь мессежээр илгээнэ. Хариу ирсний дараа дараагийнхыг илгээгээрэй.',
                )}
              </p>
              <div className="nm-field unit-setup__apn">
                <label className="nm-field__label" htmlFor={apnId}>
                  {t('Операторын APN')}
                </label>
                <input
                  id={apnId}
                  className="nm-input"
                  value={apn}
                  maxLength={63}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-invalid={wrongApn}
                  aria-describedby={`${apnId}-hint`}
                  onKeyDown={(e) => {
                    // Машины маягт дотор байрлана: Enter маягтыг хадгалахгүй.
                    if (e.key === 'Enter') e.preventDefault();
                  }}
                  onChange={(e) => {
                    setApn(e.target.value);
                    setCopied(null);
                  }}
                />
                <span id={`${apnId}-hint`} className={wrongApn ? 'nm-field__error' : 'nm-field__hint'}>
                  {wrongApn ? t('Латин үсэг, тоо, цэг, зураас') : t('SIM картын оператороос асууна уу')}
                </span>
              </div>
              <ol className="unit-setup__steps">
                {setup.steps.map((s) => {
                  const ready = readyCommand(s.command, apn);
                  return (
                    <li key={s.key}>
                      <span>{stepTitle(s.key)}</span>
                      {s.command === null ? (
                        <span className="unit-device__sub">
                          {t('Серверийн хаяг тохируулаагүй тул команд бэлэн биш')}
                        </span>
                      ) : (
                        <div className="unit-setup__cmd">
                          <code>{ready ?? s.command.replace('{apn}', 'APN')}</code>
                          <button
                            type="button"
                            className="nm-btn nm-btn--secondary nm-btn--sm"
                            aria-label={t('{0}: командыг хуулах', stepTitle(s.key))}
                            disabled={ready === null}
                            onClick={() => {
                              if (ready !== null) copy(s.key, ready);
                            }}
                          >
                            {copied?.key === s.key && copied.ok ? t('Хуулсан') : t('Хуулах')}
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>
              {copied?.ok === false && (
                <p className="nm-field__error" role="alert">
                  {t('Хуулж чадсангүй. Гараар сонгож хуулна уу')}
                </p>
              )}
              <ul className="unit-setup__notes">
                {setup.leading_spaces > 0 && (
                  <li>
                    {t(
                      'Команд {0} хоосон зайгаар эхэлнэ. Төхөөрөмжид SMS-ийн нэвтрэх нэр, нууц үг тавьсан бол зайн оронд «нэр нууц үг » гэж бичнэ.',
                      setup.leading_spaces,
                    )}
                  </li>
                )}
                {setup.factory_password && (
                  <li>
                    {t(
                      'Командад үйлдвэрийн нууц үг {0} орсон. Сольсон бол өөрийнхөөрөө бичнэ үү.',
                      setup.factory_password,
                    )}
                  </li>
                )}
                {!setup.confirmed && (
                  <li>{t('Командыг нийтийн баримтаас авсан. Загварын хувилбараас хамаарч өөр байж болно.')}</li>
                )}
              </ul>
              {setup.settings.length > 0 && (
                <>
                  <p>{t('Компьютерын тохируулагч программаар тохируулбал:')}</p>
                  <dl className="nm-dl">
                    {setup.settings.map((x) => (
                      <div key={x.name} className="unit-setup__row">
                        <dt>{x.name}</dt>
                        <dd>
                          <code>{x.value}</code>
                        </dd>
                      </div>
                    ))}
                  </dl>
                </>
              )}
            </>
          )}
        </>
      )}
    </details>
  );
}
