'use client';
// Машинуудын төлөв, бүртгэлийг store-д ачаалж, бодит цагаар шинэчилнэ. Эхний төлөв `/api/v1/states`-оос, дараа нь
// Centrifugo; бодит цаг байхгүй үед 10 сек тутмын polling (docs/12). React state-д зөвхөн тоо, холболтын төлөв, алдаа.
import { t } from '@/i18n/t';
import { useEffect, useState } from 'react';
import { connectRealtime, type RealtimeStatus } from '@/realtime/connect';
import { createPollFallback } from '@/realtime/poll-fallback';
import { toLogin } from '@/shell/to-login';
import { AuthRequiredError, loadAllStates, type TenantBlock, TenantBlockedError } from './load-states';
import { loadAllUnits } from './unit-info';
import { countUnits, type UnitsStore } from './units-store';

const LIVE_LABEL: Record<RealtimeStatus, string> = {
  connecting: t('бодит цаг: холбогдож байна…'),
  live: t('бодит цаг ●'),
  reconnecting: t('бодит цаг: дахин холбогдож байна…'),
  forbidden: t('бодит цагийн шинэчлэлгүй (эрх хүрэхгүй)'),
  error: t('бодит цаг тасарсан'),
};
/** Бодит цаг байхгүй (polling ажиллаж буй) үед төлөвийн мөрөнд нэмнэ. */
const POLLING_LABEL = t(' — 10 сек тутам шинэчилнэ');
/** Эхний холболтоос бусад бүх «live биш» төлөвт polling (эрхгүй ч гэсэн — эхний төлөв хуучрахгүй). */
const needsPolling = (s: RealtimeStatus): boolean => s !== 'live' && s !== 'connecting';

const EXPIRE_EVERY_MS = 30_000;

export interface LiveUnits {
  /** «78 машин, 8 нь газрын зураг дээр». */
  summary: string;
  /** Бодит цагийн холболтын төлөв; эхний ачаалал дуусаагүй бол `null`. */
  live: string | null;
  /** Төлөв ачаалагдсангүй. */
  error: string | null;
  blocked: TenantBlock | null;
  /** Бүртгэл (нэр, icon) ачаалагдсангүй. */
  infoFailed: boolean;
}

export function useLiveUnits(store: UnitsStore): LiveUnits {
  const [infoFailed, setInfoFailed] = useState(false);
  const [summary, setSummary] = useState<string>(t('Машинуудыг ачаалж байна…'));
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<TenantBlock | null>(null);
  const [live, setLive] = useState<RealtimeStatus | null>(null);
  const [polling, setPolling] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let disconnect: (() => void) | undefined;
    // Мессеж ирэхээ больсон машиныг хугацаагаар `offline` болгоно (API-тай ижил 15 мин).
    const sweep = setInterval(() => {
      store.getState().expire(Date.now());
    }, EXPIRE_EVERY_MS);
    const poll = createPollFallback(store, toLogin);
    // Бүртгэл (нэр, icon, өнгө) — амжилтгүй бол анхдагч icon/өнгөөр үргэлжилнэ, газрын зургийг зогсоохгүй.
    let statesLoaded = false;
    // Бүртгэл ба төлөвийн аль нь ч түрүүлж ирж болно — хоёуланд нь дахин тоолно.
    const recount = (): void => {
      if (!statesLoaded) return;
      const { units, info } = store.getState();
      const { total, placed } = countUnits(units, info);
      setSummary(t('{0} машин, {1} нь газрын зураг дээр', String(total), String(placed)));
    };
    loadAllUnits()
      .then((list) => {
        if (cancelled) return;
        store.getState().setInfo(list);
        recount();
      })
      .catch((err: unknown) => {
        if (!cancelled) setInfoFailed(true);
        if (!cancelled && !(err instanceof AuthRequiredError) && !(err instanceof TenantBlockedError)) {
          console.warn('Машинуудын бүртгэл ачаалагдсангүй — анхдагч icon-оор харуулна:', err);
        }
      });
    const onStatus = (s: RealtimeStatus): void => {
      if (cancelled) return;
      setLive(s);
      if (needsPolling(s)) poll.start();
      else poll.stop();
      setPolling(poll.active);
    };
    loadAllStates()
      .then(({ states, rejected }) => {
        if (cancelled) return;
        store.getState().replaceAll(states);
        statesLoaded = true;
        recount();
        if (rejected > 0) console.warn(`${String(rejected)} машины төлөв хэлбэр буруу тул алгассан`);
        // Эхний төлөвийн дараа: эрт ирсэн шинэчлэлийг replaceAll дарахгүй.
        // Бодит цагийн алдаа машинуудын жагсаалтыг «ачаалж чадсангүй» болгохгүй — зөвхөн төлөвийн мөрөнд.
        return connectRealtime(store, onStatus, toLogin)
          .then((stop) => {
            if (cancelled) stop();
            else disconnect = stop;
          })
          .catch((err: unknown) => {
            console.error('Бодит цагийн холболт амжилтгүй:', err);
            onStatus('error');
          });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof AuthRequiredError) {
          toLogin();
          return;
        }
        if (err instanceof TenantBlockedError) {
          setSummary('');
          setBlocked(err.block);
          return;
        }
        console.error(err);
        setSummary('');
        setError(err instanceof Error ? err.message : t('Машинуудыг ачаалж чадсангүй'));
      });
    return () => {
      cancelled = true;
      clearInterval(sweep);
      poll.stop();
      disconnect?.();
    };
  }, [store]);

  return { summary, live: live && LIVE_LABEL[live] + (polling ? POLLING_LABEL : ''), error, blocked, infoFailed };
}
