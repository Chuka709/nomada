'use client';

// И-мэйлээр ирсэн холбоос (`/export#<token>`): нэвтрэхгүйгээр байгууллагын өгөгдлийг татна. Token URL-ийн `#`-ийн ард,
// татахдаа маягтын биед: серверийн лог, хөтчийн түүхийн хүсэлтэд үлдэхгүй.
import { t } from '@/i18n/t';
import { useEffect, useState } from 'react';
import { Logo } from '@/shell/Logo';
import { browserZone } from '@/ui/zone';
import { checkLink, type LinkInfo, sizeText, tokenOf, whenIso } from './data-exports-api';

type State = { is: 'loading' | 'gone' | 'offline' } | { is: 'ready'; token: string; info: LinkInfo };

export default function ExportLink() {
  const [state, setState] = useState<State>({ is: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    const token = tokenOf(window.location.hash);
    const check = token === null ? Promise.resolve(null) : checkLink(token);
    check.then(
      (info) => {
        if (live) setState(info && token ? { is: 'ready', token, info } : { is: 'gone' });
      },
      () => {
        if (live) setState({ is: 'offline' });
      },
    );
    return () => {
      live = false;
    };
  }, [attempt]);

  return (
    <main className="blocked de-link">
      <Logo />
      <div className="blocked__card">
        {state.is === 'loading' && <p role="status">{t('Холбоосыг шалгаж байна…')}</p>}
        {state.is === 'gone' && (
          <>
            <h1>{t('Холбоос хүчингүй болсон')}</h1>
            <p>{t('Хугацаа нь дууссан эсвэл шинэ холбоосоор солигдсон. Nomada-гийн дэмжлэгээс шинийг аваарай.')}</p>
          </>
        )}
        {state.is === 'offline' && (
          <>
            <h1>{t('Холбогдож чадсангүй')}</h1>
            <p>{t('Сүлжээгээ шалгаад дахин оролдоно уу.')}</p>
            <button
              type="button"
              className="nm-btn nm-btn--primary blocked__link"
              onClick={() => {
                setState({ is: 'loading' });
                setAttempt((n) => n + 1);
              }}
            >
              {t('Дахин оролдох')}
            </button>
          </>
        )}
        {state.is === 'ready' && (
          <>
            <h1>{state.info.organization}</h1>
            <p>
              {t(
                'Байгууллагын бүх өгөгдөл нэг ZIP файлд. Хэмжээ: {0}. Холбоос {1} хүртэл хүчинтэй.',
                sizeText(state.info.bytes),
                whenIso(state.info.expires_at, browserZone()),
              )}
            </p>
            <form method="post" action="/export/file">
              <input type="hidden" name="token" value={state.token} />
              <button type="submit" className="nm-btn nm-btn--primary blocked__link">
                {t('ZIP татах')}
              </button>
            </form>
          </>
        )}
      </div>
    </main>
  );
}
