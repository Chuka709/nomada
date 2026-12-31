'use client';
// Нэг хайлт (Ctrl+K): машин, жолооч, захиалга, хуудсыг хаанаас ч олно. Эрхгүй зүйлийг API буцаахгүй: тэр хэсэг гарахгүй.
import Link from 'next/link';
import { type KeyboardEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import { listDrivers } from '@/drivers/drivers-api';
import { GeofencesError } from '@/geofences/geofence-api';
import { t } from '@/i18n/t';
import { listOrders, STATUS_LABEL } from '@/orders/orders-api';
import { useModules } from '@/shell/modules-store';
import { loadAllUnits, type UnitInfo, UnitsForbiddenError } from '@/units/unit-info';
import { useModal } from '@/ui/use-modal';
import { fold } from './fold';
import { best, exactFirst, findPages, type Hit } from './quick-search';

const MAX = 6;
const TYPING_MS = 250;
/** Сервер рүү нэг үсгээр хайхгүй. */
const MIN_REMOTE = 2;
const UNITS_FRESH_MS = 60_000;

let units: { at: number; list: Promise<UnitInfo[]> } | null = null;
/** Машины жагсаалтыг нээх бүрд биш, минутад нэг удаа. Алдсаныг санахгүй. */
function knownUnits(): Promise<UnitInfo[]> {
  if (!units || Date.now() - units.at > UNITS_FRESH_MS) {
    const list = loadAllUnits();
    units = { at: Date.now(), list };
    list.catch(() => {
      units = null;
    });
  }
  return units.list;
}
/** «№5» шиг дугаар нь хоёр тэмдэгт тул хайна. */
const isRemote = (q: string): boolean => q.length >= MIN_REMOTE && fold(q) !== '';
const denied = (err: unknown): boolean =>
  err instanceof UnitsForbiddenError || (err instanceof GeofencesError && err.status === 403);

type Kind = 'units' | 'drivers' | 'orders';
/** «№» бол зөвхөн захиалга. */
const kindsFor = (q: string, delivery: boolean): Kind[] =>
  !delivery ? ['units', 'drivers'] : q.startsWith('№') ? ['orders'] : ['units', 'drivers', 'orders'];
const TITLE: Record<Kind, string> = { units: t('Машин#олон'), drivers: t('Жолооч'), orders: t('Захиалга') };
const FIND: Record<Kind, (q: string) => Promise<Hit[]>> = {
  units: async (q) =>
    best(await knownUnits(), q, (u) => [u.name, u.plate_number, ...(u.tags ?? [])], MAX).map((u) => ({
      key: u.id,
      label: u.name,
      note: u.plate_number && u.plate_number !== u.name ? u.plate_number : '',
      href: `/units/${u.id}`,
      exact: [u.name, u.plate_number ?? ''].some((w) => fold(w) === fold(q)),
    })),
  drivers: async (q) =>
    (await listDrivers('active', q, null)).data.slice(0, MAX).map((d) => ({
      key: d.id,
      label: d.name,
      note: [d.phone, d.assignment?.unit?.name].filter(Boolean).join(' · '),
      href: `/drivers?driver=${d.id}`,
    })),
  orders: async (q) =>
    (await listOrders({ q, status: null, missing: false }, null)).data.slice(0, MAX).map((o) => ({
      key: o.id,
      label: `№${String(o.number)} ${o.customer ?? ''}`.trim(),
      note: STATUS_LABEL[o.status],
      exact: String(o.number) === fold(q),
      href: `/orders?order=${o.id}`,
    })),
};
interface Found {
  q: string;
  hits: Partial<Record<Kind, Hit[]>>;
  failed: Kind[];
}

export default function QuickSearch() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      // Гарын байрлал: кирилл гар дээр ижил товч «л» өгдөг.
      if (e.code !== 'KeyK' || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      e.preventDefault();
      setOpen(true);
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, []);
  const close = useCallback(() => {
    setOpen(false);
  }, []);
  return (
    <>
      <button
        type="button"
        className="nm-btn nm-btn--ghost nm-btn--icon nm-btn--sm app-settings-link"
        aria-label={t('Хайх')}
        aria-keyshortcuts="Control+K"
        title={t('Хайх (Ctrl+K)')}
        onClick={() => {
          setOpen(true);
        }}
      >
        <svg
          viewBox="0 0 20 20"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          aria-hidden="true"
        >
          <circle cx="8.8" cy="8.8" r="5.3" />
          <path d="m12.8 12.8 4 4" strokeLinecap="round" />
        </svg>
      </button>
      {open && <Panel onClose={close} />}
    </>
  );
}

function Panel({ onClose }: { onClose: () => void }) {
  const ref = useModal(onClose);
  const id = useId();
  const modules = useModules();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Found | null>(null);
  const delivery = !modules || modules.includes('delivery');

  useEffect(() => {
    // Эхний үсгээс өмнө ачаалж эхэлнэ. Алдааг хайх үед харуулна.
    knownUnits().catch(() => undefined);
  }, []);
  const asked = q.trim();
  const remote = isRemote(asked);
  // Хариу ирэхээс өмнө Enter дарсан: ирмэгц эхнийхийг нээнэ.
  const enter = useRef(false);
  useEffect(() => {
    enter.current = false;
    if (!isRemote(asked)) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      const kinds = kindsFor(asked, delivery);
      for (const kind of kinds) {
        const put = (hits: Hit[] | null): void => {
          if (cancelled) return;
          setFound((cur) => {
            const same = cur?.q === asked ? cur : { q: asked, hits: {}, failed: [] };
            return hits
              ? { ...same, hits: { ...same.hits, [kind]: hits } }
              : { ...same, failed: [...same.failed, kind] };
          });
        };
        FIND[kind](asked).then(put, (err: unknown) => {
          put(denied(err) ? [] : null);
        });
      }
    }, TYPING_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [asked, delivery]);

  const now = remote && found?.q === asked ? found : null;
  const kinds = kindsFor(asked, delivery);
  const waiting = remote && kinds.some((k) => !now?.hits[k] && !now?.failed.includes(k));
  const pages = findPages(asked, modules, MAX);
  const groups = exactFirst([
    ...kinds.map((k) => ({ title: TITLE[k], hits: now?.hits[k] ?? [] })),
    { title: t('Хуудас'), hits: pages },
  ]).filter((g) => g.hits.length > 0);
  const status = waiting
    ? t('Хайж байна…')
    : now && now.failed.length > 0
      ? t('Зарим хэсгээс хайж чадсангүй: {0}', now.failed.map((k) => TITLE[k]).join(', '))
      : asked !== '' && groups.length === 0
        ? remote
          ? t('«{0}» олдсонгүй', asked)
          : t('Дахиад нэг үсэг бичнэ үү')
        : '';

  useEffect(() => {
    if (waiting || !enter.current) return;
    enter.current = false;
    ref.current?.querySelector<HTMLElement>('.qs__hit')?.click();
  }, [waiting, ref]);

  const move = (e: KeyboardEvent<HTMLElement>): void => {
    const links = [...(ref.current?.querySelectorAll<HTMLElement>('.qs__hit') ?? [])];
    const at = links.findIndex((x) => x === document.activeElement);
    if (e.key === 'ArrowDown') links[Math.min(at + 1, links.length - 1)]?.focus();
    else if (e.key === 'ArrowUp') (at <= 0 ? ref.current?.querySelector('input') : links[at - 1])?.focus();
    else if (e.key === 'Enter' && asked !== '' && document.activeElement instanceof HTMLInputElement) {
      // Ачаалж дуусаагүй байхад эхний мөр солигдож болно: андуурч өөр зүйл нээхгүй.
      if (waiting) enter.current = true;
      else links[0]?.click();
    } else return;
    e.preventDefault();
  };

  return (
    <dialog
      ref={ref}
      className="nm-dialog qs"
      aria-label={t('Хайх')}
      onKeyDown={move}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="qs__top">
        <input
          className="nm-input"
          type="search"
          autoFocus
          maxLength={200}
          aria-label={t('Машин, жолооч, захиалга, хуудас хайх')}
          aria-describedby={`${id}-s`}
          placeholder={t('Машин, жолооч, захиалга, хуудас')}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
          }}
        />
        <button type="button" className="nm-btn nm-btn--ghost" onClick={onClose}>
          {t('Хаах')}
        </button>
      </div>
      <p className="nm-muted qs__status" id={`${id}-s`} role="status">
        {status}
      </p>
      <div className="qs__list">
        {groups.map((g) => (
          <section key={g.title} aria-label={g.title}>
            <h2>{g.title}</h2>
            <ul>
              {g.hits.map((h) => (
                <li key={h.key}>
                  <Link
                    href={h.href}
                    className="qs__hit"
                    prefetch={false}
                    onClick={(e) => {
                      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
                      onClose();
                      // Нээлттэй хуудас дотроо өөр мөр нээхэд (жолооч → жолооч) хуудас нь хаягаа дахин уншдаггүй.
                      if (h.href.split('?')[0] === window.location.pathname && h.href.includes('?')) {
                        e.preventDefault();
                        window.location.assign(h.href);
                      }
                    }}
                  >
                    <span>{h.label}</span>
                    {h.note !== '' && <span className="nm-muted">{h.note}</span>}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </dialog>
  );
}
