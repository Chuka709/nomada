'use client';

// Ажилтны нэвтэрсэн төхөөрөмж: гээгдсэн утас, компьютерыг гаргах. Бүртгэл нь хаагдахгүй.
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { GeofencesError } from '@/geofences/geofence-api';
import { SessionRow } from '@/sessions/SessionRow';
import {
  deviceName,
  endUserSession,
  getUserSessions,
  type Session,
  type UserSessions as List,
} from '@/sessions/sessions-api';
import { Dialog } from '@/ui/dialogs';
import type { User } from './users-api';

export function UserSessions({
  user,
  onClose,
  onEndAll,
  onError,
}: {
  user: User;
  onClose: () => void;
  onEndAll: () => void;
  onError: (err: unknown) => string;
}) {
  const [list, setList] = useState<(List & { at: number }) | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const load = useCallback(
    () =>
      getUserSessions(user.id).then(
        (l) => {
          setList({ ...l, at: Date.now() });
        },
        (err: unknown) => {
          setNote({ text: onError(err), bad: true });
        },
      ),
    [user.id, onError],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const end = async (s: Session) => {
    setBusy(s.id);
    setNote(null);
    try {
      await endUserSession(user.id, s.id);
      setNote({ text: `${deviceName(s)} төхөөрөмжөөс гаргалаа`, bad: false });
    } catch (err) {
      setNote({ text: onError(err), bad: !(err instanceof GeofencesError && err.status === 404) });
    }
    await load();
    setBusy(null);
  };
  const push = list?.other_push_devices ?? 0;
  const any = list !== null && (list.data.length > 0 || push > 0);

  return (
    <Dialog title={`${user.display_name}: нэвтэрсэн төхөөрөмж`} onClose={onClose}>
      <div className="nm-dialog__body us-sessions">
        {list === null && !note && <p className="nm-muted">Ачаалж байна…</p>}
        {list?.data.length === 0 && (
          <p className="nm-muted">
            {push > 0
              ? `Нээлттэй нэвтрэлт алга. Харин ${String(push)} хөтөч анхааруулгын мэдэгдэл авсаар байна`
              : 'Одоо нэвтэрсэн төхөөрөмж алга'}
          </p>
        )}
        {list !== null && list.data.length > 0 && (
          <ul className="ss-list">
            {list.data.map((s) => (
              <SessionRow
                key={s.id}
                s={s}
                now={list.at}
                busy={busy === s.id}
                disabled={busy !== null}
                onEnd={() => void end(s)}
              />
            ))}
          </ul>
        )}
        <p className={note?.bad ? 'wh-bad' : 'nm-muted'} role="status" aria-live="polite">
          {note?.text}
        </p>
        {any && (
          <p className="nm-muted">
            Гаргасан ч нууц үгийг нь мэддэг хүн дахин нэвтэрч чадна. Төхөөрөмж гээгдсэн бол нууц үг солих холбоос
            илгээнэ үү.
          </p>
        )}
        <p className="ss-history">
          <Link href={`/settings/logins?user=${encodeURIComponent(user.id)}`}>Нэвтрэлтийн түүх</Link>
        </p>
      </div>
      <div className="nm-dialog__footer">
        {any && (
          <button type="button" className="nm-btn nm-btn--danger" disabled={busy !== null} onClick={onEndAll}>
            Бүгдийг гаргах
          </button>
        )}
        <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
          Хаах
        </button>
      </div>
    </Dialog>
  );
}
