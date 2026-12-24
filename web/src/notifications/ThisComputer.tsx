'use client';

// Тохиргоо → Миний мэдэгдэл: энэ хөтөчийн дуу, компьютерын мэдэгдэл.
import { useState, useSyncExternalStore } from 'react';
import { chime } from '@/alerts/chime';
import { parsePrefs, rawPrefs, type SignalPrefs, type SoundLevel, watchPrefs, writePrefs } from '@/alerts/signal';
import { Switch } from './Switch';

const LEVELS: Record<SoundLevel, string> = {
  off: 'Дуугүй',
  critical: 'Зөвхөн ноцтой',
  warning: 'Анхааруулга ба ноцтой',
  all: 'Бүх анхааруулга',
};
const ASKED = 'nomada:notification-permission';
type Permission = NotificationPermission | 'unsupported';
const permission = (): Permission => ('Notification' in window ? Notification.permission : 'unsupported');

const DESKTOP_HINT: Record<Permission, string> = {
  granted: 'Nomada далд эсвэл жижгэрүүлсэн байхад дэлгэцийн буланд гарна',
  default: 'Nomada далд эсвэл жижгэрүүлсэн байхад дэлгэцийн буланд гарна. Асаахад хөтөч зөвшөөрөл асууна',
  denied: 'Хөтөч энэ сайтын мэдэгдлийг хориглосон. Хаягийн мөрний зүүн талын тэмдгээс мэдэгдлийг зөвшөөрнө үү',
  unsupported: 'Энэ хөтөч компьютерын мэдэгдлийг дэмждэггүй',
};

export function ThisComputer() {
  const raw = useSyncExternalStore(watchPrefs, rawPrefs, () => '');
  const prefs = parsePrefs(raw);
  const perm = useSyncExternalStore<Permission>(watchPermission, permission, () => 'default');
  const [note, setNote] = useState<string | null>(null);
  const save = (p: SignalPrefs) => {
    setNote(writePrefs(p) ? null : 'Энэ хөтөч тохиргоо хадгалахыг зөвшөөрөхгүй байна');
  };
  const on = prefs.desktop && perm === 'granted';

  const toggle = async () => {
    if (on) {
      save({ ...prefs, desktop: false });
      return;
    }
    const answer = perm === 'default' ? await Notification.requestPermission() : perm;
    if (answer === 'granted') save({ ...prefs, desktop: true });
    // Зөвшөөрлийн өөрчлөлт өөрөө мэдэгддэггүй.
    window.dispatchEvent(new Event(ASKED));
  };

  return (
    <div className="nt-card">
      <h2>Энэ компьютер дээр</h2>
      <label className="nt-row">
        <span>
          Дуу
          <span className="nm-muted nt-sub">
            Nomada нээлттэй байхад дуугарна. Хуудсыг шинээр нээсэн бол нэг удаа дарсны дараа дуу гарч эхэлнэ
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
                setNote(ok ? null : 'Хөтөч дуу гаргахыг зөвшөөрсөнгүй. Сайтын дууны тохиргоог шалгана уу');
              });
            }}
          >
            {kind === 'soft' ? 'Энгийн дууг сонсох' : 'Ноцтой дууг сонсох'}
          </button>
        ))}
      </div>
      <div className="nt-row">
        <span>
          Компьютерын мэдэгдэл
          <span className="nm-muted nt-sub">{DESKTOP_HINT[perm]}</span>
        </span>
        <Switch
          on={on}
          label="Компьютерын мэдэгдэл"
          disabled={perm === 'denied' || perm === 'unsupported'}
          onToggle={() => void toggle()}
        />
      </div>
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
