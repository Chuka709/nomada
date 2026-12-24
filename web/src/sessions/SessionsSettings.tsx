'use client';

// Тохиргоо → Нэвтэрсэн төхөөрөмж: өөрийн нээлттэй нэвтрэлтүүд, танихгүйг нь гаргах.
import { useCallback, useEffect, useId, useState } from 'react';
import { GeofencesError } from '@/geofences/geofence-api';
import { Switch } from '@/notifications/Switch';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { useModal } from '@/ui/use-modal';
import { whenText } from '@/ui/when';
import { ago } from '@/units/device-api';
import { ListState } from '@/users/ListState';
import {
  deviceName,
  endOtherSessions,
  endSession,
  getSessions,
  setNewDeviceMail,
  type Session,
  type Sessions,
} from './sessions-api';

export default function SessionsSettings() {
  const { block, handle } = useSettingsErrors();
  const [list, setList] = useState<(Sessions & { at: number }) | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [notice, setNotice] = useState<{ text: string; bad?: boolean } | null>(null);

  const load = useCallback(
    () =>
      getSessions(navigator.userAgent).then(
        (l) => {
          setList({ ...l, at: Date.now() });
          setFailed(null);
        },
        (err: unknown) => {
          setFailed(handle(err));
        },
      ),
    [handle],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const end = async (s: Session) => {
    setBusy(s.id);
    setNotice(null);
    try {
      await endSession(s.id);
      setNotice({ text: `${deviceName(s)} төхөөрөмжөөс гаргалаа` });
    } catch (err) {
      // Аль хэдийн гарсан: жагсаалт шинэчлэгдэхэд алга болно.
      setNotice({ text: handle(err), bad: !(err instanceof GeofencesError && err.status === 404) });
    }
    await load();
    setBusy(null);
  };

  const toggleMail = async (on: boolean) => {
    setBusy('mail');
    setNotice(null);
    try {
      await setNewDeviceMail(on);
      setList((l) => l && { ...l, new_device_mail: on });
      setNotice({ text: on ? 'И-мэйл мэдэгдлийг асаалаа' : 'И-мэйл мэдэгдлийг унтраалаа' });
    } catch (err) {
      setNotice({ text: handle(err), bad: true });
    }
    setBusy(null);
  };

  const others = list?.data.filter((s) => !s.current) ?? [];
  const push = list?.other_push_devices ?? 0;
  return (
    <section className="settings-main nt" aria-labelledby="ss-title">
      <header className="settings-main__head">
        <div>
          <h1 id="ss-title">Нэвтэрсэн төхөөрөмж</h1>
          <p className="nm-muted">Таны бүртгэлээр Nomada нээлттэй байгаа хөтчүүд.</p>
        </div>
      </header>
      <p className={`settings-main__notice${notice?.bad ? ' is-bad' : ''}`} role="status" aria-live="polite">
        {notice?.text}
      </p>
      {(block !== null || failed !== null || !list) && (
        <ListState
          block={block}
          loading={failed === null}
          failed={failed === null ? null : { text: failed, forbidden: false }}
          forbidden=""
          retry={() => void load()}
        />
      )}
      {!block && list && failed === null && (
        <>
          <ul className="ss-list">
            {list.data.map((s) => (
              <Row
                key={s.id}
                s={s}
                now={list.at}
                busy={busy === s.id}
                disabled={busy !== null}
                onEnd={() => void end(s)}
              />
            ))}
          </ul>
          {(others.length > 0 || push > 0) && (
            <div className="nt-card">
              <div className="nt-row">
                <span>
                  Бусад бүх төхөөрөмжөөс гарах
                  <span className="nm-muted nt-sub">
                    {push > 0
                      ? `${String(push)} хөтөч анхааруулгын мэдэгдэл авч байна. Тэдгээр ч зогсоно`
                      : 'Зөвхөн энэ төхөөрөмж нэвтэрсэн хэвээр үлдэнэ'}
                  </span>
                </span>
                <button
                  type="button"
                  className="nm-btn nm-btn--danger nm-btn--sm"
                  disabled={busy !== null}
                  onClick={() => {
                    setAsking(true);
                  }}
                >
                  Бүгдийг гаргах
                </button>
              </div>
            </div>
          )}
          <div className="nt-card">
            <div className="nt-row">
              <span>
                Шинэ төхөөрөмжөөс нэвтрэхэд и-мэйл авах
                <span className="nm-muted nt-sub">
                  Урьд нэвтэрч байгаагүй хөтчөөс нэвтрэхэд илгээнэ. Нууц цонх ч шинэд тооцогдоно
                </span>
              </span>
              <Switch
                on={list.new_device_mail}
                label="Шинэ төхөөрөмжөөс нэвтрэхэд и-мэйл авах"
                disabled={busy !== null}
                onToggle={() => void toggleMail(!list.new_device_mail)}
              />
            </div>
          </div>
          <div className="nt-card">
            <h2>Танихгүй төхөөрөмж байна уу?</h2>
            <p>
              Гаргаад нууц үгээ солино уу. Эндээс гараад, нэвтрэх хуудасны «Нууц үгээ мартсан уу?» холбоосоор шинэ нууц
              үг тавина.
            </p>
          </div>
        </>
      )}
      {asking && (
        <EndOthers
          onClose={() => {
            setAsking(false);
          }}
          onDone={() => {
            setAsking(false);
            setNotice({ text: 'Бусад бүх төхөөрөмжөөс гаргалаа' });
            void load();
          }}
          onError={handle}
        />
      )}
    </section>
  );
}

function Row({
  s,
  now,
  busy,
  disabled,
  onEnd,
}: {
  s: Session;
  now: number;
  busy: boolean;
  disabled: boolean;
  onEnd: () => void;
}) {
  const name = deviceName(s);
  return (
    <li className="ss-row">
      <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
        {s.mobile ? (
          <path d="M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM10.5 18h3" />
        ) : (
          <path d="M4 5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM9 20h6M12 16v4" />
        )}
      </svg>
      <div className="ss-row__main">
        <div className="ss-row__name">
          {name}
          {s.current && <span className="nm-tag">Энэ төхөөрөмж</span>}
        </div>
        <div className="nm-muted">
          {!s.current && <>Сүүлд {ago(Date.parse(s.last_seen_at), now)}. </>}
          Нэвтэрсэн: {whenText(s.started_at, new Date(now))}
          {s.ip && <>. IP {s.ip}</>}
        </div>
      </div>
      {!s.current && (
        <button
          type="button"
          className="nm-btn nm-btn--secondary nm-btn--sm"
          disabled={disabled}
          aria-label={`${name}: гаргах`}
          onClick={onEnd}
        >
          {busy ? 'Гаргаж байна…' : 'Гаргах'}
        </button>
      )}
    </li>
  );
}

function EndOthers({
  onClose,
  onDone,
  onError,
}: {
  onClose: () => void;
  onDone: () => void;
  onError: (err: unknown) => string;
}) {
  const [close] = useState(() => onClose);
  const ref = useModal(close);
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <dialog ref={ref} className="nm-dialog uf-dialog" role="alertdialog" aria-labelledby={titleId}>
      <div className="nm-dialog__body">
        <h2 className="nm-dialog__title" id={titleId}>
          Бусад бүх төхөөрөмжөөс гарах уу?
        </h2>
        <p className="nm-muted">
          Тэдгээр дээр дахин нэвтрэх шаардлагатай болно. Хадгалаагүй ажил алдагдаж, анхааруулгын мэдэгдэл очихоо болино.
        </p>
        {error && (
          <p className="uf-dialog__error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="nm-dialog__footer">
        <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose} autoFocus>
          Болих
        </button>
        <button
          type="button"
          className="nm-btn nm-btn--danger"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            endOtherSessions().then(onDone, (err: unknown) => {
              setError(onError(err));
              setBusy(false);
            });
          }}
        >
          {busy ? 'Гаргаж байна…' : 'Бүгдийг гаргах'}
        </button>
      </div>
    </dialog>
  );
}
