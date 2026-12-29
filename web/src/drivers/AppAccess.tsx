'use client';
// Жолоочийн самбар дахь «Аппын эрх»: нээх, нэг удаагийн холбоос (QR), түгжээ, бүх төхөөрөмжөөс гаргах, хаах.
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
    <section className="ord-sec" aria-label="Жолоочийн апп">
      <h3>Жолоочийн апп</h3>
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
                ? act('Эрх нээх', 'primary', () => {
                    setDialog('open');
                  })
                : access.locked
                  ? act('Түгжээ тайлах', 'primary', () => {
                      setBusy(true);
                      appAction(id, 'unlock')
                        .then(
                          () => {
                            done('Түгжээ тайлагдлаа.');
                          },
                          (err: unknown) => {
                            setError(onError(err));
                          },
                        )
                        .finally(() => {
                          setBusy(false);
                        });
                    })
                  : act('Шинэ холбоос', access.status === 'expired' ? 'primary' : 'secondary', () => {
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
                  PIN-ээ мартсан: шинэ холбоос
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
                  Бүх төхөөрөмжөөс гаргах
                </button>
              )}
              <button
                type="button"
                className="drv-link"
                onClick={() => {
                  setDialog('close');
                }}
              >
                Эрх хаах
              </button>
            </div>
          )}
          {access.status !== 'none' && <AppUnits driver={driver} canManage={canManage} onError={onError} />}
          {canSeeLogins && access.login !== null && (
            <p className="ss-history">
              <Link href={`/settings/logins?driver=${encodeURIComponent(id)}`}>Нэвтрэлтийн түүх</Link>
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
          title="Бүх төхөөрөмжөөс гаргах уу?"
          text={`${driver.name} утсаа гээсэн бол ашиглана. PIN хэвээр үлдэж, дахин нэвтэрч болно. Хүн PIN-ийг нь мэдсэн бол «Шинэ холбоос» гаргаарай.`}
          action="Гаргах"
          run={() => appAction(id, 'logout')}
          onError={onError}
          onClose={cancel}
          onDone={() => {
            done('Бүх төхөөрөмжөөс гаргалаа. Нээлттэй апп 5 минутын дотор гарна.');
          }}
        />
      )}
      {dialog === 'close' && (
        <Confirm
          title="Аппын эрхийг хаах уу?"
          text={`${driver.name} апп руу дахин орж чадахгүй. Дараа нь шинэ холбоосоор нээж болно.`}
          action="Эрх хаах"
          run={() => closeAppAccess(id)}
          onError={onError}
          onClose={cancel}
          onDone={() => {
            done('Аппын эрх хаагдлаа.');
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
      <Dialog title="Холбоос бэлэн" onClose={onClose}>
        <div className="nm-dialog__body drv-invite">
          <Qr text={url} />
          <ol>
            <li>{driver.name} утасныхаа камераар уншуулна.</li>
            <li>6 оронтой PIN-ээ өөрөө тавина.</li>
            <li>
              Дараа нь <b className="nm-num">{invite.login}</b> ба PIN-ээрээ нэвтэрнэ.
            </li>
          </ol>
          <p className="nm-muted">
            {localTime(invite.expires_at).slice(0, 16)} хүртэл, нэг удаа ажиллана. Холбоосыг зөвхөн энэ хүнд өгнө үү:
            цонхыг хаасны дараа дахин харуулахгүй.
          </p>
          {copied === false && (
            <p className="uf-dialog__error" role="alert">
              Хуулж чадсангүй. Холбоосыг сонгож хуулна уу: <span className="in-url">{url}</span>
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
            {copied ? 'Хуулагдлаа' : 'Холбоос хуулах'}
          </button>
          <button type="button" className="nm-btn nm-btn--primary" onClick={onClose}>
            Болсон
          </button>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title={renew ? 'Шинэ холбоос гаргах уу?' : 'Аппын эрх нээх'} onClose={onClose}>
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
              ? `Одоогийн PIN тэр даруй хүчингүй болж, бүх төхөөрөмжөөс гарна. ${driver.name} шинэ холбоосоор PIN-ээ дахин тавина.`
              : `Нэг удаагийн холбоос гарна. ${driver.name} PIN-ээ өөрөө тавих тул та харахгүй.`}
          </p>
          {error && (
            <p className="uf-dialog__error" role="alert">
              {error}
            </p>
          )}
          {ask && (
            <div className="nm-field">
              <label className="nm-field__label" htmlFor={field}>
                Нэвтрэх нэр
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
              <small className="nm-muted">Утасны дугаар, эсвэл латин үсэг, тоо. Жишээ нь bat.99112233</small>
            </div>
          )}
        </div>
        <div className="nm-dialog__footer">
          <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
            Болих
          </button>
          <button type="submit" className="nm-btn nm-btn--primary" disabled={busy}>
            {busy ? 'Гаргаж байна…' : 'Холбоос гаргах'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
