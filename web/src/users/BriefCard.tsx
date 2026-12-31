'use client';
// Өглөөний товч мэдээ (ADR-0050): хэнд очихыг админ сонгоно. Сонголт бүр шууд хадгалагдана.
import { t } from '@/i18n/t';
import { useState } from 'react';
import { Switch } from '@/notifications/Switch';
import { Dialog } from '@/ui/dialogs';
import { searchUsers, updateUser, type User } from './users-api';

const SEARCH_FROM = 8;
const NAMES = 3;

export function BriefCard({
  users,
  onError,
  onChanged,
}: {
  users: readonly User[];
  onError: (err: unknown) => string;
  /** Цонх хаагдахад жагсаалтыг дахин уншина. */
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  // Урилгаа хүлээж аваагүй, хаагдсан хүнд очихгүй.
  const active = users.filter((u) => u.status === 'active');
  const on = active.filter((u) => u.morning_brief);
  // Хуучин API.
  if (!users.some((u) => u.morning_brief !== undefined)) return null;
  const names = on
    .slice(0, NAMES)
    .map((u) => u.display_name)
    .join(', ');
  return (
    <div className="nt-card">
      <div className="nt-row">
        <span>
          {t('Өглөөний товч мэдээ')}
          <span className="nm-muted nt-sub">
            {on.length === 0
              ? t('Хэнд ч илгээхгүй байна')
              : on.length > NAMES
                ? t('Авдаг: {0} ба өөр {1}', names, String(on.length - NAMES))
                : t('Авдаг: {0}', names)}
          </span>
        </span>
        <button
          type="button"
          className="nm-btn nm-btn--secondary nm-btn--sm"
          onClick={() => {
            setOpen(true);
          }}
        >
          {t('Хүн сонгох')}
        </button>
      </div>
      {open && (
        <BriefDialog
          users={active}
          onError={onError}
          onClose={() => {
            setOpen(false);
            onChanged();
          }}
        />
      )}
    </div>
  );
}

function BriefDialog({
  users,
  onError,
  onClose,
}: {
  users: readonly User[];
  onError: (err: unknown) => string;
  onClose: () => void;
}) {
  const [on, setOn] = useState(() => new Set(users.filter((u) => u.morning_brief).map((u) => u.id)));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const rows = searchUsers([...users], q);
  const toggle = async (u: User) => {
    setBusy(u.id);
    setError(null);
    try {
      const saved = await updateUser(u.id, { morning_brief: !on.has(u.id) });
      setOn((old) => {
        const next = new Set(old);
        if (saved.morning_brief) next.add(u.id);
        else next.delete(u.id);
        return next;
      });
    } catch (err) {
      setError(onError(err));
    }
    setBusy(null);
  };
  return (
    <Dialog title={t('Өглөөний товч мэдээ')} onClose={onClose}>
      <div className="nm-dialog__body uf-dialog__fields">
        <p className="nm-muted">
          {t(
            'Сонгосон хүнд өглөө 07:30-д анхаарах зүйлсийн товчийг Telegram эсвэл и-мэйлээр илгээнэ. Зөвхөн өөрийнх нь харах машин орно. Анхаарах зүйлгүй өдөр ирэхгүй.',
          )}
        </p>
        {users.length > SEARCH_FROM && (
          <input
            type="search"
            className="nm-input"
            placeholder={t('Нэр, и-мэйл, үүргээр хайх')}
            aria-label={t('Хэрэглэгч хайх')}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
            }}
          />
        )}
        {rows.length === 0 && <p className="nm-muted">{t('Ийм хэрэглэгч олдсонгүй')}</p>}
        <ul className="us-brief">
          {rows.map((u) => (
            <li key={u.id}>
              <span>
                {u.display_name}
                <span className="nm-muted nt-sub">{u.role.name}</span>
              </span>
              <Switch
                on={on.has(u.id)}
                label={t('Өглөөний товч мэдээ: {0}', u.display_name)}
                disabled={busy !== null || !(u.editable || u.self)}
                onToggle={() => void toggle(u)}
              />
            </li>
          ))}
        </ul>
        {users.some((u) => !u.editable && !u.self) && (
          <p className="nm-muted">{t('Танаас илүү эрхтэй хүнийхийг өөрчлөх боломжгүй.')}</p>
        )}
      </div>
      {error && (
        <p className="uf-dialog__error" role="alert">
          {error}
        </p>
      )}
      <div className="nm-dialog__footer">
        <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
          {t('Хаах')}
        </button>
      </div>
    </Dialog>
  );
}
