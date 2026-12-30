'use client';
// Жолоочийн самбар дахь «Аппын эрх»: нээх, нэг удаагийн холбоос (QR), түгжээ, бүх төхөөрөмжөөс гаргах, хаах.
import { rich } from '@/i18n/rich';
import { t } from '@/i18n/t';
import Link from 'next/link';
import { useCallback, useEffect, useId, useState } from 'react';
import { localTime } from '@/messages/messages-api';
import { Confirm, Dialog } from '@/ui/dialogs';
import { Qr } from '@/ui/Qr';
import AppUnits from './AppUnits';
import {
  accessText,
  type AppAccess as Access,
  appAction,
  closeAppAccess,
  getAppAccess,
  type Invite,
  inviteUrl,
  openAppAccess,
} from './app-access-api';
import type { Driver } from './drivers-api';

export default function AppAccess({
  driver,
  canManage,
  canSeeLogins,
  onError,
}: {
  driver: Driver;
  canManage: boolean;
  canSeeLogins: boolean;
  onError: (err: unknown) => string;
}) {
  const [access, setAccess] = useState<Access | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'open' | 'renew' | 'logout' | 'close' | null>(null);
  const [busy, setBusy] = useState(false);
  const { id } = driver;
  const load = useCallback(
    () =>
      getAppAccess(id).then(
        (a) => {
          setAccess(a);
          setError(null);
        },
        (err: unknown) => {
          setError(onError(err));
        },
      ),
    [id, onError],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const done = (text: string) => {
    setDialog(null);
    setNotice(text);
    void load();
  };
  const cancel = () => {
    setDialog(null);
  };
  const text = access && accessText(access);
  const act = (label: string, kind: 'primary' | 'secondary', onClick: () => void) => (
    <button type="button" className={`nm-btn nm-btn--${kind} nm-btn--sm`} disabled={busy} onClick={onClick}>
      {label}
    </button>
  );

  return (
    <section className="ord-sec" aria-label={t('Жолоочийн апп')}>
      <h3>{t('Жолоочийн апп')}</h3>
      {error && (
        <p className="nm-field__error" role="alert">
          {error}
        </p>
      )}
      <p className="drv-notice" role="status">
        {notice}
      </p>
      {access && text && (
        <>
          <div className="drv-unit">
            <div className="drv-app">
              <b data-state={access.locked ? 'locked' : access.status}>{text.title}</b>
              <small className="nm-muted nm-num">{text.detail}</small>
            </div>
            {canManage &&
              (access.status === 'none'
                ? act(t('Эрх нээх'), 'primary', () => {
                    setDialog('open');
                  })
                : access.locked
                  ? act(t('Түгжээ тайлах'), 'primary', () => {
                      setBusy(true);
                      appAction(id, 'unlock')
                        .then(
                          () => {
                            done(t('Түгжээ тайлагдлаа.'));
                          },
                          (err: unknown) => {
                            setError(onError(err));
                          },
                        )
                        .finally(() => {
                          setBusy(false);
                        });
                    })
                  : act(t('Шинэ холбоос'), access.status === 'expired' ? 'primary' : 'secondary', () => {
                      setDialog(access.status === 'active' ? 'renew' : 'open');
                    }))}
          </div>
          {canManage && access.status !== 'none' && (
            <div className="drv-photo">
              {access.locked && (
                <button
                  type="button"
                  className="drv-link"
                  onClick={() => {
                    setDialog('renew');
                  }}
                >
                  {t('PIN-ээ мартсан: шинэ холбоос')}
                </button>
              )}
              {access.status === 'active' && (
                <button
                  type="button"
                  className="drv-link"
                  onClick={() => {
                    setDialog('logout');
                  }}
                >
                  {t('Бүх төхөөрөмжөөс гаргах')}
                </button>
              )}
              <button
                type="button"
                className="drv-link"
                onClick={() => {
                  setDialog('close');
                }}
              >
                {t('Эрх хаах')}
              </button>
            </div>
          )}
          {access.status !== 'none' && <AppUnits driver={driver} canManage={canManage} onError={onError} />}
          {canSeeLogins && access.login !== null && (
            <p className="ss-history">
              <Link href={`/settings/logins?driver=${encodeURIComponent(id)}`}>{t('Нэвтрэлтийн түүх')}</Link>
            </p>
          )}
        </>
      )}
      {(dialog === 'open' || dialog === 'renew') && (
        <InviteDialog
          driver={driver}
          login={access?.login ?? null}
          renew={dialog === 'renew'}
          onError={onError}
          onClose={() => {
            setDialog(null);
            setNotice(null);
            void load();
          }}
        />
      )}
      {dialog === 'logout' && (
        <Confirm
          title={t('Бүх төхөөрөмжөөс гаргах уу?')}
          text={t(
            '{0} утсаа гээсэн бол ашиглана. PIN хэвээр үлдэж, дахин нэвтэрч болно. Хүн PIN-ийг нь мэдсэн бол «Шинэ холбоос» гаргаарай.',
            driver.name,
          )}
          action={t('Гаргах')}
          run={() => appAction(id, 'logout')}
          onError={onError}
          onClose={cancel}
          onDone={() => {
            done(t('Бүх төхөөрөмжөөс гаргалаа. Нээлттэй апп 5 минутын дотор гарна.'));
          }}
        />
      )}
      {dialog === 'close' && (
        <Confirm
          title={t('Аппын эрхийг хаах уу?')}
          text={t('{0} апп руу дахин орж чадахгүй. Дараа нь шинэ холбоосоор нээж болно.', driver.name)}
          action={t('Эрх хаах')}
          run={() => closeAppAccess(id)}
          onError={onError}
          onClose={cancel}
          onDone={() => {
            done(t('Аппын эрх хаагдлаа.'));
          }}
        />
      )}
    </section>
  );
}

function InviteDialog({
  driver,
  login,
  renew,
  onError,
  onClose,
}: {
  driver: Driver;
  login: string | null;
  renew: boolean;
  onError: (err: unknown) => string;
  onClose: () => void;
}) {
  const [name, setName] = useState(login ?? '');
  // Нэвтрэх нэрийг анхнаасаа асуухгүй: утас нь эзэлсэн эсвэл алга бол л.
  const [ask, setAsk] = useState(false);
  const [invite, setInvite] = useState<Invite | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<boolean | null>(null);
  const field = useId();
  if (invite) {
    const url = inviteUrl(window.location.origin, invite.token);
    return (
      <Dialog title={t('Холбоос бэлэн')} onClose={onClose}>
        <div className="nm-dialog__body drv-invite">
          <Qr text={url} />
          <ol>
            <li>{t('{0} утасныхаа камераар уншуулна.', driver.name)}</li>
            <li>{t('6 оронтой PIN-ээ өөрөө тавина.')}</li>
            <li>{rich(t('Дараа нь {0} ба PIN-ээрээ нэвтэрнэ.'), <b className="nm-num">{invite.login}</b>)}</li>
          </ol>
          <p className="nm-muted">
            {t(
              '{0} хүртэл, нэг удаа ажиллана. Холбоосыг зөвхөн энэ хүнд өгнө үү: цонхыг хаасны дараа дахин харуулахгүй.',
              localTime(invite.expires_at).slice(0, 16),
            )}
          </p>
          {copied === false && (
            <p className="uf-dialog__error" role="alert">
              {t('Хуулж чадсангүй. Холбоосыг сонгож хуулна уу:')} <span className="in-url">{url}</span>
            </p>
          )}
        </div>
        <div className="nm-dialog__footer">
          <button
            type="button"
            className="nm-btn nm-btn--secondary"
            onClick={() => {
              navigator.clipboard.writeText(url).then(
                () => {
                  setCopied(true);
                },
                () => {
                  setCopied(false);
                },
              );
            }}
          >
            {copied ? t('Хуулагдлаа') : t('Холбоос хуулах')}
          </button>
          <button type="button" className="nm-btn nm-btn--primary" onClick={onClose}>
            {t('Болсон')}
          </button>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title={renew ? t('Шинэ холбоос гаргах уу?') : t('Аппын эрх нээх')} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          openAppAccess(driver.id, ask ? name.trim() : null)
            .then(setInvite, (err: unknown) => {
              setError(onError(err));
              setAsk(true);
            })
            .finally(() => {
              setBusy(false);
            });
        }}
      >
        <div className="nm-dialog__body">
          <p className="nm-muted">
            {renew
              ? t(
                  'Одоогийн PIN тэр даруй хүчингүй болж, бүх төхөөрөмжөөс гарна. {0} шинэ холбоосоор PIN-ээ дахин тавина.',
                  driver.name,
                )
              : t('Нэг удаагийн холбоос гарна. {0} PIN-ээ өөрөө тавих тул та харахгүй.', driver.name)}
          </p>
          {error && (
            <p className="uf-dialog__error" role="alert">
              {error}
            </p>
          )}
          {ask && (
            <div className="nm-field">
              <label className="nm-field__label" htmlFor={field}>
                {t('Нэвтрэх нэр')}
              </label>
              <input
                id={field}
                className="nm-input"
                value={name}
                maxLength={64}
                autoComplete="off"
                autoFocus
                required
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
              <small className="nm-muted">{t('Утасны дугаар, эсвэл латин үсэг, тоо. Жишээ нь bat.99112233')}</small>
            </div>
          )}
        </div>
        <div className="nm-dialog__footer">
          <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
            {t('Болих')}
          </button>
          <button type="submit" className="nm-btn nm-btn--primary" disabled={busy}>
            {busy ? t('Гаргаж байна…') : t('Холбоос гаргах')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
