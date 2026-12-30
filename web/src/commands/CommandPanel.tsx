'use client';
// Сонгосон машины GPRS командын таб (M08, ADR-0015): загварын сангийн командыг илгээх, сүүлийн түүх, хүлээгдэж
// буйг цуцлах. Нээлттэй (queued/sent) команд байх хооронд түүхийг 2 сек тутам дахин асууна — gateway → stream →
// PostgreSQL-ийн төлөв ихэвчлэн 1 сек дотор шинэчлэгдэнэ. `commands.send` эрхгүй бол юу ч харуулахгүй.
import { t } from '@/i18n/t';
import { useCallback, useEffect, useState } from 'react';
import { dateTime, userZone } from '@/ui/zone';
import { AuthRequiredError } from '@/units/load-states';
import {
  availableCommands,
  canSendCommands,
  cancelCommand,
  COMMAND_LABEL,
  isOpen,
  listCommands,
  sendCommand,
  STATUS_LABEL,
  type DeviceCommand,
} from './commands-api';

/** Илгээсэн эсвэл дөнгөж үүссэн командыг ойр ойрхон (хариу ихэвчлэн секундэд ирнэ). */
const POLL_FAST_MS = 2_000;
/** Төхөөрөмж холбогдоогүй үед команд хэдэн цаг queued байж болно — сервер рүү ачаалал бага. */
const POLL_SLOW_MS = 15_000;
const FAST_WINDOW_MS = 30_000;

/** Дараагийн асуулт хүртэлх хугацаа: sent эсвэл 30 сек-ээс шинэ queued байвал хурдан. */
export function pollDelay(items: readonly DeviceCommand[], nowMs: number): number {
  const fast = items.some(
    (c) => isOpen(c, nowMs) && (c.status === 'sent' || Date.parse(c.created_at) + FAST_WINDOW_MS > nowMs),
  );
  return fast ? POLL_FAST_MS : POLL_SLOW_MS;
}

interface Props {
  unitId: string;
  onAuthRequired: () => void;
}

type Load =
  | { kind: 'loading' }
  | { kind: 'forbidden' }
  | { kind: 'ready'; commands: string[] }
  | { kind: 'error'; message: string };

/** Машин солигдоход эцэг `key={unitId}`-ээр шинээр үүсгэнэ — төлөвийг effect дотор цэвэрлэх шаардлагагүй. */
export default function CommandPanel({ unitId, onAuthRequired }: Props) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  // Түүх ба түүнийг татсан цаг: «нээлттэй» эсэхийг render дотор Date.now()-гүйгээр тооцно.
  const [history, setHistoryState] = useState<{ items: DeviceCommand[]; at: number }>({ items: [], at: 0 });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const setHistory = useCallback((update: (items: DeviceCommand[]) => DeviceCommand[]) => {
    setHistoryState((h) => ({ items: update(h.items), at: Date.now() }));
  }, []);

  const fail = useCallback(
    (err: unknown, fallback: string): string => {
      if (err instanceof AuthRequiredError) {
        onAuthRequired();
        return '';
      }
      console.error(err);
      return err instanceof Error ? err.message : fallback;
    },
    [onAuthRequired],
  );

  // Эрх, боломжит командууд, түүх.
  useEffect(() => {
    const ac = new AbortController();
    // Функцээр: await-ийн дараа TypeScript өмнөх шалгалтын нарийсгалыг хадгалдаг.
    const gone = (): boolean => ac.signal.aborted;
    void (async () => {
      try {
        const allowed = await canSendCommands();
        if (gone()) return;
        if (!allowed) {
          setLoad({ kind: 'forbidden' });
          return;
        }
        const [commands, items] = await Promise.all([availableCommands(unitId), listCommands(unitId)]);
        if (gone()) return;
        setHistory(() => items);
        setLoad({ kind: 'ready', commands });
      } catch (err) {
        if (!gone()) setLoad({ kind: 'error', message: fail(err, t('Командыг ачаалж чадсангүй')) });
      }
    })();
    return () => {
      ac.abort();
    };
  }, [unitId, fail, setHistory]);

  // Нээлттэй команд байх хооронд түүхийг шинэчилнэ. Алдаа гарвал ч `at`-ийг шинэчилж дахин оролдоно — эс бөгөөс
  // нэг удаагийн сүлжээний алдаа асуухыг бүрмөсөн зогсоож төлөв гацна.
  const open = history.items.some((c) => isOpen(c, history.at));
  useEffect(() => {
    if (!open) return;
    const ac = new AbortController();
    const timer = setTimeout(
      () => {
        listCommands(unitId)
          .then((items) => {
            if (ac.signal.aborted) return;
            setMessage(null);
            setHistory(() => items);
          })
          .catch((err: unknown) => {
            if (ac.signal.aborted) return;
            setMessage(fail(err, t('Командын түүхийг шинэчилж чадсангүй')));
            setHistory((items) => items);
          });
      },
      pollDelay(history.items, history.at),
    );
    return () => {
      ac.abort();
      clearTimeout(timer);
    };
  }, [open, history, unitId, fail, setHistory]);

  const send = (command: string): void => {
    setBusy(true);
    setMessage(null);
    sendCommand(unitId, command)
      .then((c) => {
        setHistory((h) => [c, ...h.filter((x) => x.id !== c.id)]);
      })
      .catch((err: unknown) => {
        setMessage(fail(err, t('Команд илгээж чадсангүй')));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const cancel = (id: string): void => {
    setBusy(true);
    setMessage(null);
    cancelCommand(unitId, id)
      .then(() => listCommands(unitId))
      .then((items) => {
        setHistory(() => items);
      })
      .catch((err: unknown) => {
        setMessage(fail(err, t('Команд цуцалж чадсангүй')));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  if (load.kind === 'forbidden') return null;

  return (
    <>
      {load.kind === 'loading' && (
        <p role="status" className="nm-muted">
          {t('Ачаалж байна…')}
        </p>
      )}
      {load.kind === 'error' && load.message && (
        <p role="alert" className="cmd__err">
          {load.message}
        </p>
      )}
      {load.kind === 'ready' && load.commands.length === 0 && (
        <p className="nm-muted">{t('Төхөөрөмжийн загвар тодорхойгүй эсвэл команд дэмждэггүй.')}</p>
      )}
      {load.kind === 'ready' && load.commands.length > 0 && (
        <div className="cmd__actions">
          {load.commands.map((c) => (
            <button
              key={c}
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm"
              disabled={busy || open}
              onClick={() => {
                send(c);
              }}
            >
              {COMMAND_LABEL[c] ?? c}
            </button>
          ))}
        </div>
      )}
      {open && <p className="nm-muted">{t('Өмнөх командын хариуг хүлээж байна…')}</p>}
      {message && (
        <p role="alert" className="cmd__err">
          {message}
        </p>
      )}

      {history.items.length > 0 && (
        <ol className="cmd__list">
          {history.items.map((c) => (
            <li key={c.id} className="cmd__item">
              <div className="cmd__row">
                <span>{COMMAND_LABEL[c.command] ?? c.command}</span>
                <span className="cmd__state" data-state={c.status}>
                  {STATUS_LABEL[c.status]}
                </span>
              </div>
              <span className="cmd__time nm-num">{formatTime(c.responded_at ?? c.sent_at ?? c.created_at)}</span>
              {c.response && <pre className="cmd__resp">{c.response}</pre>}
              {c.error && <div className="cmd__err">{c.error}</div>}
              {c.status === 'queued' && isOpen(c, history.at) && (
                <div>
                  <button
                    type="button"
                    className="nm-btn nm-btn--ghost nm-btn--sm"
                    disabled={busy}
                    onClick={() => {
                      cancel(c.id);
                    }}
                  >
                    {t('Цуцлах#үйлдэл')}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

const formatTime = (iso: string): string => dateTime(Date.parse(iso), userZone());
