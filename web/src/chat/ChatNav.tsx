'use client';

// Дээд цэсний «Чат» холбоос: уншаагүй ярианы тоо. Дохио агуулгагүй бөгөөд алдагдаж болзошгүй тул үе үе асууж нөхнө.
import { t } from '@/i18n/t';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { GeofencesError, VIEW_ONLY } from '@/geofences/geofence-api';
import { connectChannel } from '@/realtime/connect-channel';
import { TenantBlockedError } from '@/units/load-states';
import { countUnread } from './chat-api';
import { announce, CHANGED, TOUCHED } from './chat-events';

const POLL_LIVE_MS = 60_000;
const POLL_FALLBACK_MS = 15_000;

export function ChatNav({ current }: { current: boolean }) {
  const [count, setCount] = useState(0);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    const life = { stopped: false, live: false };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disconnect: (() => void) | undefined;
    const schedule = (ms = life.live ? POLL_LIVE_MS : POLL_FALLBACK_MS) => {
      clearTimeout(timer);
      if (!life.stopped) timer = setTimeout(() => void refresh(true), ms);
    };
    const refresh = async (tell: boolean) => {
      clearTimeout(timer);
      if (tell) announce(CHANGED);
      try {
        const n = await countUnread();

        if (life.stopped) return;
        setCount(n);
      } catch (err) {
        if (
          err instanceof TenantBlockedError ||
          (err instanceof GeofencesError && [401, 403, VIEW_ONLY].includes(err.status))
        ) {
          life.stopped = true;
          disconnect?.();
          if (err instanceof GeofencesError && err.status === 403) setHidden(true);
          return;
        }
      }
      schedule();
    };
    // Олон мессеж зэрэг ирвэл нэг л удаа.
    const soon = () => {
      schedule(300);
    };
    const touched = () => {
      void refresh(false);
    };

    void refresh(false)
      .then(async () => {
        if (life.stopped) return;
        const close = await connectChannel('chat', soon, (live) => {
          const back = live && !life.live;
          life.live = live;
          // Салсан хооронд ирснийг нөхнө.
          if (back) soon();
          else schedule();
        });
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- дээрхтэй адил
        if (life.stopped) close();
        else disconnect = close;
      })
      .catch((err: unknown) => {
        console.warn('Чатын бодит цагийн суваг холбогдсонгүй:', err);
      });
    window.addEventListener(TOUCHED, touched);
    return () => {
      life.stopped = true;
      clearTimeout(timer);
      window.removeEventListener(TOUCHED, touched);
      disconnect?.();
    };
  }, []);

  if (hidden) return null;
  return (
    <Link href="/chat" aria-current={current ? 'page' : undefined}>
      {t('Чат')}
      {count > 0 && (
        <span className="nm-navcount chat-count" aria-label={t('{0} уншаагүй яриа', String(count))}>
          {count > 99 ? '99+' : count}
        </span>
      )}
    </Link>
  );
}
