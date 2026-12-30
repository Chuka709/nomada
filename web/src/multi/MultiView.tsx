'use client';
// Хэд хэдэн машиныг зэрэг харах (M01): зүүн талд жагсаалт, баруун талд машин бүрийн цонх. Сонголт хаяг (URL) ба
// хөтөчид үлдэнэ: холбоосоор хуваалцаж, дараа нээхэд сэргэнэ.
import { t } from '@/i18n/t';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useStore } from 'zustand';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import UnitSidebar from '@/units/UnitSidebar';
import { createUnitsStore } from '@/units/units-store';
import { useLiveUnits } from '@/units/use-live-units';
import { MAX_MULTI, mirrorPicked, parseIds, toggleId } from './multi';
import { UnitWindow } from './UnitWindow';

const KEY = 'nomada.map.multi';
const readSaved = (): string => {
  try {
    return window.localStorage.getItem(KEY) ?? '';
  } catch {
    return '';
  }
};
const never = (): (() => void) => () => undefined;
const ignore = (): void => undefined;

export default function MultiView({ initial }: { initial: string | null }) {
  const [store] = useState(createUnitsStore);
  const [picked] = useState(createUnitsStore);
  const { summary, live, error, blocked, infoFailed } = useLiveUnits(store);
  const saved = useSyncExternalStore(never, readSaved, () => '');
  // Энэ хуудсанд сонгосон → URL → өмнө нь хадгалсан.
  const [chosen, setChosen] = useState<string | null>(initial);
  const wanted = chosen ?? saved;
  const info = useStore(store, (s) => s.info);
  // Устсан, архивласан, харах эрхгүй болсон машин: бүртгэл ирмэгц хасагдана.
  const { ids, lost } = useMemo(() => {
    const all = parseIds(wanted);
    const found = info.size === 0 ? all : all.filter((id) => info.has(id) && info.get(id)?.active !== false);
    return { ids: found, lost: all.length - found.length };
  }, [wanted, info]);
  const [listOpen, setListOpen] = useState<boolean | null>(null);
  const open = listOpen ?? ids.length === 0;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 15_000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  useEffect(() => mirrorPicked(store, picked, ids), [store, picked, ids]);
  // Хадгалснаас сэргээсэн үед ч хаягийн мөрийг хуулж хуваалцаж болно.
  useEffect(() => {
    window.history.replaceState(null, '', ids.length > 0 ? `/map/multi?units=${ids.join(',')}` : '/map/multi');
  }, [ids]);

  const toggle = useCallback(
    (id: string) => {
      const next = toggleId(ids, id).join(',');
      setListOpen(open);
      setChosen(next);
      try {
        window.localStorage.setItem(KEY, next);
      } catch {
        // Хувийн горимд хадгалахгүй байж болно.
      }
    },
    [ids, open],
  );
  const picks = useMemo(() => ids.map((id) => ({ id, slot: -1 })), [ids]);

  if (blocked) return <TenantBlockedNotice block={blocked} />;
  return (
    <div className="monitor">
      {open && !error && (
        <UnitSidebar
          store={store}
          view="type"
          infoFailed={infoFailed}
          selected={null}
          picks={picks}
          multi
          onSelect={toggle}
          onFilter={ignore}
          onClose={() => {
            setListOpen(false);
          }}
        />
      )}
      <section className="mv" aria-label={t('Зэрэг харах')}>
        <div className="mv__bar">
          <h1>{t('Зэрэг харах')}</h1>
          <span className="mv__status" role="status">
            {error ? '' : (live ?? summary)}
            {lost > 0 && t(' · {0} машин олдсонгүй тул хасав', String(lost))}
          </span>
          {!open && !error && (
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm"
              onClick={() => {
                setListOpen(true);
              }}
            >
              {t('Машин сонгох ({0}/{1})', ids.length, MAX_MULTI)}
            </button>
          )}
          <Link href="/map" className="nm-btn nm-btn--ghost nm-btn--sm">
            {t('Нэг зураг руу буцах')}
          </Link>
        </div>
        {error ? (
          <div className="nm-notice nm-notice--danger mv__msg" role="alert">
            <div>
              <div className="nm-notice__title">{t('Машинуудыг ачаалж чадсангүй')}</div>
              {error}
            </div>
          </div>
        ) : ids.length === 0 ? (
          <div className="nm-empty">
            <strong>{t('Харах машинуудаа сонгоно уу')}</strong>
            <span>
              {t(
                'Жагсаалтаас {0} хүртэл машин сонгоход тус бүр өөрийн цонхтой гарч, газрын зураг нь машинаа дагана.',
                MAX_MULTI,
              )}
            </span>
          </div>
        ) : (
          <div className="mv__grid" data-count={ids.length}>
            {ids.map((id) => (
              <UnitWindow key={id} unitId={id} store={picked} now={now} onRemove={toggle} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
