'use client';

// Тохиргоо → Миний мэдэгдэл: энэ хөтөчийн дуу, компьютерын мэдэгдэл.
import { t } from '@/i18n/t';
import { useState, useSyncExternalStore } from 'react';
import { chime } from '@/alerts/chime';
import { disablePush, enablePush, parsePush, pushSupported, rawPush, watchPush } from '@/alerts/push';
import { parsePrefs, rawPrefs, type SignalPrefs, type SoundLevel, watchPrefs, writePrefs } from '@/alerts/signal';
import { Switch } from './Switch';

const LEVELS: Record<SoundLevel, string> = {
  off: t('Дуугүй'),
  critical: t('Зөвхөн ноцтой'),
  warning: t('Анхааруулга ба ноцтой'),
  all: t('Бүх анхааруулга'),
};
const ASKED = 'nomada:notification-permission';
type Permission = NotificationPermission | 'unsupported';
const permission = (): Permission => ('Notification' in window ? Notification.permission : 'unsupported');

const DESKTOP_HINT: Record<Permission, string> = {
  granted: t('Nomada далд эсвэл жижгэрүүлсэн байхад дэлгэцийн буланд гарна'),
  default: t('Nomada далд эсвэл жижгэрүүлсэн байхад дэлгэцийн буланд гарна. Асаахад хөтөч зөвшөөрөл асууна'),
  denied: t('Хөтөч энэ сайтын мэдэгдлийг хориглосон. Хаягийн мөрний зүүн талын тэмдгээс мэдэгдлийг зөвшөөрнө үү'),
  unsupported: t('Энэ хөтөч компьютерын мэдэгдлийг дэмждэггүй'),
};

/** `push` — серверийн нийтийн түлхүүр; байхгүй бол зөвхөн нээлттэй табаас мэдэгдэнэ. */
export function ThisComputer({
  pushKey,
  user,
  testing,
  onTest,
}: {
  pushKey: string | null;
  user: string;
  testing: boolean;
  onTest: () => void;
}) {
  const push = parsePush(useSyncExternalStore(watchPush, rawPush, () => ''))?.user === user;
  const [busy, setBusy] = useState(false);
  const raw = useSyncExternalStore(watchPrefs, rawPrefs, () => '');
  const prefs = parsePrefs(raw);
  const perm = useSyncExternalStore<Permission>(watchPermission, permission, () => 'default');
  const [note, setNote] = useState<string | null>(null);
  const save = (p: SignalPrefs) => {
    setNote(writePrefs(p) ? null : t('Энэ хөтөч тохиргоо хадгалахыг зөвшөөрөхгүй байна'));
  };
  const on = prefs.desktop && perm === 'granted';

  const canPush = useSyncExternalStore(
    () => () => undefined,
    () => pushKey !== null && pushSupported(),
    () => false,
  );
  const startPush = async () => {
    if (pushKey === null || !canPush) return;
    setBusy(true);
    try {
      await enablePush(pushKey, user);
      setNote(null);
    } catch (err) {
      console.warn('Push асаасангүй:', err);
      setNote(t('Nomada хаалттай үеийн мэдэгдлийг асааж чадсангүй. Сүлжээгээ шалгаад дахин оролдоно уу'));
    }
    setBusy(false);
  };
  const toggle = async () => {
    if (on) {
      save({ ...prefs, desktop: false });
      await disablePush().catch((err: unknown) => {
        console.warn('Push бүртгэл серверээс хасагдсангүй:', err);
      });
      return;
    }
    const answer = perm === 'default' ? await Notification.requestPermission() : perm;
    if (answer === 'granted') save({ ...prefs, desktop: true });
    // Зөвшөөрлийн өөрчлөлт өөрөө мэдэгддэггүй.
    window.dispatchEvent(new Event(ASKED));
    if (answer === 'granted') await startPush();
  };
  const hint =
    on && push
      ? t(
          'Nomada хаалттай байсан ч дэлгэцийн буланд гарна. Хөтөч ажиллаж байх ёстой. Түвшин, чимээгүй цаг дээрх тохиргоогоор',
        )
      : DESKTOP_HINT[perm];

  return (
    <div className="nt-card">
      <h2>{t('Энэ компьютер дээр')}</h2>
      <label className="nt-row">
        <span>
          {t('Дуу')}
          <span className="nm-muted nt-sub">
            {t('Nomada нээлттэй байхад дуугарна. Хуудсыг шинээр нээсэн бол нэг удаа дарсны дараа дуу гарч эхэлнэ')}
          </span>
        </span>
        <select
          className="nm-select"
          value={prefs.sound}
          onChange={(e) => {
            save({ ...prefs, sound: e.target.value as SoundLevel });
          }}
        >
          {(Object.keys(LEVELS) as SoundLevel[]).map((k) => (
            <option key={k} value={k}>
              {LEVELS[k]}
            </option>
          ))}
        </select>
      </label>
      <div className="nt-actions">
        {(['soft', 'urgent'] as const).map((kind) => (
          <button
            key={kind}
            type="button"
            className="nm-btn nm-btn--secondary nm-btn--sm"
            onClick={() => {
              void chime(kind).then((ok) => {
                setNote(ok ? null : t('Хөтөч дуу гаргахыг зөвшөөрсөнгүй. Сайтын дууны тохиргоог шалгана уу'));
              });
            }}
          >
            {kind === 'soft' ? t('Энгийн дууг сонсох') : t('Ноцтой дууг сонсох')}
          </button>
        ))}
      </div>
      <div className="nt-row">
        <span>
          {t('Компьютерын мэдэгдэл')}
          <span className="nm-muted nt-sub">{hint}</span>
        </span>
        <Switch
          on={on}
          label={t('Компьютерын мэдэгдэл')}
          disabled={busy || perm === 'denied' || perm === 'unsupported'}
          onToggle={() => void toggle()}
        />
      </div>
      {on && canPush && (
        <div className="nt-actions">
          {push ? (
            <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" disabled={testing} onClick={onTest}>
              {testing ? t('Илгээж байна…') : t('Туршиж үзэх')}
            </button>
          ) : (
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm"
              disabled={busy}
              onClick={() => void startPush()}
            >
              {busy ? t('Асааж байна…') : t('Nomada хаалттай үед ч авах')}
            </button>
          )}
        </div>
      )}
      <p className="nm-field__error" role="status">
        {note}
      </p>
    </div>
  );
}
/** Хаягийн мөрнөөс зөвшөөрлийг өөрчлөөд буцаж ирэхэд шинэчилнэ. */
function watchPermission(f: () => void): () => void {
  window.addEventListener('focus', f);
  window.addEventListener(ASKED, f);
  return () => {
    window.removeEventListener('focus', f);
    window.removeEventListener(ASKED, f);
  };
}
