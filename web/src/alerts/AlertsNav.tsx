'use client';

// Дээд цэсний «Анхааруулга» холбоос: хүлээн аваагүй тоо, шинэ анхааруулгын цонх (M02, ADR-0019 §7). Түлхэлт алдагдаж
// болзошгүй тул (Centrifugo унасан, таб унтсан) тоог, сүүлийн анхааруулгуудыг үе үе асууж нөхнө.
import { t } from '@/i18n/t';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { GeofencesError } from '@/geofences/geofence-api';
import { useSessionId } from '@/shell/modules-store';
import { TenantBlockedError } from '@/units/load-states';
import { announce } from './announce';
import { announceArrived, HANDLED } from './alert-events';
import { clock, sensorsText } from './alert-list';
import { countAlerts, listAlerts } from './alerts-api';
import { unlockSound } from './chime';
import { connectAlerts } from './connect-alerts';
import {
  addPopups,
  catchUpFrom,
  dismiss,
  fromAlert,
  hideOld,
  type Incoming,
  type PopupState,
  restore,
  VISIBLE,
} from './popups';
import { onPushOpen, syncPush } from './push';
import { SEVERITY_LABEL } from './rule-form';
import { readPrefs } from './signal';

const KEY = 'nomada.alerts';
const COUNT_CAP = 100;
const POLL_LIVE_MS = 60_000;
const POLL_FALLBACK_MS = 15_000;

export function AlertsNav({ current, user }: { current: boolean; user: string }) {
  const [count, setCount] = useState(0);
  // null — серверт ба эхний зураглалд: sessionStorage зөвхөн хөтөчид.
  const [popups, setPopups] = useState<PopupState | null>(null);
  const state = useRef<PopupState | null>(null);
  const paused = useRef(false);
  const router = useRouter();
  const session = useSessionId();

  const update = useCallback((f: (s: PopupState) => PopupState) => {
    if (!state.current) return;
    const next = f(state.current);
    if (next === state.current) return;
    state.current = next;
    setPopups(next);
    try {
      sessionStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // Хадгалах боломжгүй (хувийн горим): энэ хуудсанд л харагдана.
    }
  }, []);

  useEffect(() => {
    let raw: string | null = null;
    try {
      raw = sessionStorage.getItem(KEY);
    } catch {
      // дээрхтэй адил
    }
    const initial = restore(raw, user, Date.now());
    state.current = initial;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sessionStorage зөвхөн эффектэд уншигдана
    setPopups(initial);

    const life = { stopped: false, live: false };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disconnect: (() => void) | undefined;

    const show = (list: Incoming[]) => {
      const seen = new Set(state.current?.seen);
      const fresh = list.filter((a) => !seen.has(a.id));
      if (fresh.length === 0) return;
      update((s) => addPopups(s, fresh, Date.now()));
      announceArrived();
      announce(fresh, (href) => {
        router.push(href);
      }).catch((err: unknown) => {
        console.warn('Анхааруулгын дуу, мэдэгдэл гарсангүй:', err);
      });
    };
    const refresh = async () => {
      clearTimeout(timer);
      try {
        const asked = Date.now();
        const s = state.current;
        const [n, recent] = await Promise.all([
          countAlerts(),
          s ? listAlerts({ status: 'new', from: catchUpFrom(s, asked), limit: 50 }) : null,
        ]);
        if (life.stopped) return;
        setCount(n.count);
        if (recent) show(recent.data.filter((a) => !a.late).map(fromAlert));
        update((x) => ({ ...x, since: asked }));
      } catch (err) {
        // Эрхгүй, нэвтрээгүй, блоклогдсон: дахин асуухгүй. Хуудас өөрөө мэдэгдэнэ.
        if (err instanceof TenantBlockedError || (err instanceof GeofencesError && [401, 403].includes(err.status))) {
          life.stopped = true;
          disconnect?.();
          return;
        }
      }
      schedule();
    };
    const schedule = () => {
      clearTimeout(timer);
      if (life.stopped) return;
      timer = setTimeout(() => void refresh(), life.live ? POLL_LIVE_MS : POLL_FALLBACK_MS);
    };
    // Түлхэлт бүрт асуухгүй: олон зэрэг ирвэл нэг л удаа.
    const soon = () => {
      clearTimeout(timer);
      if (!life.stopped) timer = setTimeout(() => void refresh(), 1000);
    };

    void refresh();
    connectAlerts(
      (a) => {
        show([a]);
        soon();
      },
      (live) => {
        const back = live && !life.live;
        life.live = live;
        if (back) soon();
        else schedule();
      },
    ).then(
      (close) => {
        if (life.stopped) close();
        else disconnect = close;
      },
      (err: unknown) => {
        // Асуулгаар үргэлжилнэ.
        console.warn('Анхааруулгын бодит цагийн суваг холбогдсонгүй:', err);
      },
    );
    const handled = (e: Event) => {
      const ids = (e as CustomEvent<string[]>).detail;
      update((s) => dismiss(s, ids));
      soon();
    };
    window.addEventListener(HANDLED, handled);
    const hide = setInterval(() => {
      // Хүн хараагүй байхад алга болгохгүй.
      if (!paused.current && document.visibilityState === 'visible') update((s) => hideOld(s, Date.now()));
    }, 1000);
    return () => {
      life.stopped = true;
      clearTimeout(timer);
      clearInterval(hide);
      window.removeEventListener(HANDLED, handled);
      disconnect?.();
    };
  }, [router, update, user]);

  useEffect(() => {
    syncPush(user, session).catch((err: unknown) => {
      console.warn('Push бүртгэл шинэчлэгдсэнгүй:', err);
    });
  }, [user, session]);

  useEffect(
    () =>
      onPushOpen((path) => {
        router.push(path);
      }),
    [router],
  );

  // Хөтөч эхний даралтаас өмнө дуу гаргуулдаггүй.
  useEffect(() => {
    const unlock = () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
      if (readPrefs().sound !== 'off') void unlockSound();
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  const items = popups?.items ?? [];
  const hidden = items.length - VISIBLE;
  return (
    <>
      <Link href="/alerts" aria-current={current ? 'page' : undefined}>
        {t('Анхааруулга')}
        {count > 0 && (
          <span className="nm-navcount" aria-label={t('{0} хүлээн аваагүй', String(count))}>
            {count >= COUNT_CAP ? '99+' : count}
          </span>
        )}
      </Link>
      {popups &&
        createPortal(
          <section
            className="al-popups"
            aria-label={t('Шинэ анхааруулга')}
            aria-live="polite"
            onPointerEnter={() => {
              paused.current = true;
            }}
            onPointerLeave={() => {
              paused.current = false;
            }}
            onFocus={() => {
              paused.current = true;
            }}
            onBlur={() => {
              paused.current = false;
            }}
          >
            {items.slice(0, VISIBLE).map((p) => (
              <div key={p.id} className={`al-popup is-${p.severity}`}>
                <Link
                  href={`/alerts?id=${p.id}`}
                  onClick={() => {
                    update((s) => dismiss(s, [p.id]));
                  }}
                >
                  <span className="nm-strong">{p.rule_name}</span>
                  {(p.message ?? sensorsText(p)) && <span className="nm-num">{p.message ?? sensorsText(p)}</span>}
                  <span className="al-popup__who">
                    {p.unit_name}
                    <span className="nm-muted nm-num">
                      {SEVERITY_LABEL[p.severity]} · {clock(new Date(p.fired_at))}
                    </span>
                  </span>
                </Link>
                <button
                  type="button"
                  className="nm-btn nm-btn--ghost nm-btn--icon nm-btn--sm"
                  aria-label={t('«{0}» мэдэгдлийг хаах', p.rule_name)}
                  onClick={() => {
                    // Дарсан товч алга болоход blur ирэхгүй байж болно.
                    paused.current = false;
                    update((s) => dismiss(s, [p.id]));
                  }}
                >
                  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                    <path d="m4 4 8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                  </svg>
                </button>
              </div>
            ))}
            {hidden > 0 && (
              <div className="al-popups__more">
                <Link
                  href="/alerts"
                  onClick={() => {
                    update((s) =>
                      dismiss(
                        s,
                        s.items.map((p) => p.id),
                      ),
                    );
                  }}
                >
                  {t('ба өөр {0} анхааруулга', hidden)}
                </Link>
                <button
                  type="button"
                  className="nm-btn nm-btn--ghost nm-btn--sm"
                  onClick={() => {
                    paused.current = false;
                    update((s) =>
                      dismiss(
                        s,
                        s.items.map((p) => p.id),
                      ),
                    );
                  }}
                >
                  {t('Бүгдийг хаах')}
                </button>
              </div>
            )}
          </section>,
          document.body,
        )}
    </>
  );
}
