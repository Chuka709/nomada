'use client';
// Админ вэбээс нээгдэнэ (`/support-view#<token>`). Token-гүй бол горим дууссаны дараах хуудас.
import { t } from '@/i18n/t';
import { useEffect, useRef, useState } from 'react';
import { Logo } from '@/shell/Logo';
import { forgetModules } from '@/shell/modules-store';

type State = 'opening' | 'ended' | 'gone' | 'offline';

const TEXT: Record<State, { title: string; body: string }> = {
  opening: { title: t('Нээж байна…'), body: '' },
  ended: { title: t('Харах горим дууссан'), body: t('Дахин харах бол админ вэбээс шалтгаанаа бичиж шинээр нээнэ үү.') },
  gone: {
    title: t('Холбоос хүчингүй болсон'),
    body: t('Холбоос 2 минутын дотор нэг л удаа нээгдэнэ. Админ вэбээс шинийг аваарай.'),
  },
  offline: { title: t('Холбогдож чадсангүй'), body: t('Сүлжээгээ шалгаад админ вэбээс шинэ холбоос аваарай.') },
};

export default function SupportViewEntry() {
  const [state, setState] = useState<State>('opening');
  const started = useRef(false);
  useEffect(() => {
    // Холбоос нэг удаагийн: эффект давтагдвал хоёр дахь нь «хүчингүй» болгоно.
    if (started.current) return;
    started.current = true;
    const token = window.location.hash.slice(1);
    window.history.replaceState(null, '', '/support-view');
    const run = async (): Promise<State | null> => {
      if (!token) return 'ended';
      try {
        const res = await fetch('/support-view/open', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token }),
          signal: AbortSignal.timeout(15_000),
        });
        if (res.status === 410) return 'gone';
        if (!res.ok) return 'offline';
      } catch {
        return 'offline';
      }
      // Өмнө нь энэ хөтчөөр орсон байгууллагын модуль үлдэхгүй.
      forgetModules();
      window.location.replace('/map');
      return null;
    };
    void run().then((s) => {
      if (s) setState(s);
    });
  }, []);
  const { title, body } = TEXT[state];
  return (
    <main className="blocked de-link">
      <Logo />
      <div className="blocked__card" role="status">
        <h1>{title}</h1>
        {body && <p>{body}</p>}
      </div>
    </main>
  );
}
