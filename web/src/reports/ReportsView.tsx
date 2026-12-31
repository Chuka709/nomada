'use client';

// Тайлан (M03, ADR-0020): зүүн талд миний тайлангууд, баруун талд шинэ захиалга эсвэл сонгосон тайлан. Тооцоог сервер
// дараалалд хийдэг тул хуудсаа хаасан ч үргэлжилнэ; нээлттэй байхад төлөвийг асууж шинэчилнэ.
import { t } from '@/i18n/t';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { GeofencesError } from '@/geofences/geofence-api';
import { toLogin } from '@/shell/to-login';
import { TenantBlockedError } from '@/units/load-states';
import { NewReport } from './NewReport';
import { goalStart, runName, type Start, startFrom } from './goals';
import { dateTime, isOpen, period, statusText, scopeText } from './report-format';
import { ReportResult } from './ReportResult';
import { cancelRun, createRun, getRun, listRuns, type ReportRun, type TableKey } from './reports-api';

const POLL_MS = 1_500;
/** Зэрэг асуух нээлттэй тайлангийн тоо. */
const POLL_MAX = 5;

function messageOf(err: unknown): string {
  if (err instanceof GeofencesError && err.status === 401) {
    toLogin();
    return t('Нэвтрэх хуудас руу шилжиж байна…');
  }
  return err instanceof GeofencesError || err instanceof TenantBlockedError
    ? err.message
    : t('Алдаа гарлаа. Дахин оролдоно уу');
}

export default function ReportsView({ selected, goal }: { selected: string | null; goal: TableKey | null }) {
  const [runs, setRuns] = useState<ReportRun[] | null>(null);
  const [id, setId] = useState(selected);
  const [error, setError] = useState<string | null>(null);
  const [start, setStart] = useState<Start | null>(() => (goal ? goalStart([goal], 'month', new Date()) : null));
  const [listOpen, setListOpen] = useState(false);

  const select = useCallback((next: string | null) => {
    setId(next);
    setError(null);
    setStart(null);
    setListOpen(false);
    window.history.replaceState(null, '', next ? `/reports?id=${next}` : '/reports');
  }, []);
  const merge = useCallback((list: ReportRun[]) => {
    setRuns((cur) => (cur ?? []).map((r) => list.find((x) => x.id === r.id) ?? r));
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = async (): Promise<ReportRun[]> => {
      const list = await listRuns();
      if (selected === null || list.some((r) => r.id === selected)) return list;
      // Жагсаалтад сүүлийн 50 л орно: хуучин тайлангийн холбоосыг тусад нь авна. Үгүй бол «олдсонгүй» гэж харуулна.
      const old = await getRun(selected).catch(() => null);
      return old ? [...list, old] : list;
    };
    load().then(
      (list) => {
        if (!cancelled) setRuns(list);
      },
      (err: unknown) => {
        if (cancelled) return;
        setRuns([]);
        setError(messageOf(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [selected]);

  // Нээлттэй тайлангуудын төлөв. Таб нуугдсан үед асуухгүй.
  const open = (runs ?? [])
    .filter(isOpen)
    .slice(-POLL_MAX)
    .map((r) => r.id)
    .join(',');
  useEffect(() => {
    if (open === '') return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async (): Promise<void> => {
      if (!document.hidden) {
        const got = await Promise.allSettled(open.split(',').map((x) => getRun(x)));
        if (cancelled) return;
        merge(got.flatMap((g) => (g.status === 'fulfilled' ? [g.value] : [])));
      }
      timer = setTimeout(() => void tick(), POLL_MS);
    };
    timer = setTimeout(() => void tick(), POLL_MS / 3);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, merge]);

  const run = runs?.find((r) => r.id === id) ?? null;
  const cancel = async (r: ReportRun): Promise<void> => {
    try {
      merge([await cancelRun(r.id)]);
    } catch (err) {
      // 409: яг дуусчихсан — шинэ төлөвийг авна.
      if (err instanceof GeofencesError && err.status === 409) {
        await getRun(r.id).then(
          (x) => {
            merge([x]);
          },
          () => undefined,
        );
      } else setError(messageOf(err));
    }
  };

  const add = (r: ReportRun): void => {
    setRuns((cur) => [r, ...(cur ?? [])]);
    select(r.id);
  };
  /** Ижил тайланг ижил өдрүүдээр, одоогийн хэмжих нэгжээр. */
  const repeat = async (r: ReportRun): Promise<void> => {
    try {
      const { tables } = startFrom(r, new Date());
      add(
        await createRun({
          ...r.order,
          ...(r.name === null ? {} : { name: r.name }),
          tables: [...tables],
          from_date: r.from_date,
          to_date: r.to_date,
        }),
      );
    } catch (err) {
      setError(messageOf(err));
    }
  };

  return (
    <div className="reports">
      <aside className="rep-side" aria-label={t('Миний тайлангууд')}>
        <div className="rep-side__top">
          <button
            type="button"
            className="nm-btn nm-btn--primary rep-side__new"
            aria-current={run === null ? 'true' : undefined}
            onClick={() => {
              select(null);
            }}
          >
            {t('Шинэ тайлан')}
          </button>
          <Link href="/reports/schedules" className="nm-btn nm-btn--secondary">
            {t('Хуваарь')}
          </Link>
        </div>
        {runs === null ? (
          <p className="nm-muted rep-side__msg">{t('Ачаалж байна…')}</p>
        ) : runs.length === 0 ? (
          <p className="nm-muted rep-side__msg">{t('Гаргасан тайлан энд 30 хоног хадгалагдана.')}</p>
        ) : (
          <>
            <button
              type="button"
              className="nm-btn nm-btn--ghost rep-side__toggle"
              aria-expanded={listOpen}
              aria-controls="rep-list"
              onClick={() => {
                setListOpen(!listOpen);
              }}
            >
              {t('Өмнөх тайлангууд ({0})', String(runs.length))}
            </button>
            <ul id="rep-list" className={listOpen ? 'rep-list is-open' : 'rep-list'}>
              {runs.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    className="rep-item"
                    aria-current={r.id === id ? 'true' : undefined}
                    onClick={() => {
                      select(r.id);
                    }}
                  >
                    <span className="rep-item__name">{runName(r)}</span>
                    <span className={`rep-item__status is-${r.status}`}>{statusText(r)}</span>
                    <span className="nm-muted rep-item__period">
                      {scopeText(r.scope_label)} · {period(r)}
                    </span>
                    <span className="nm-muted rep-item__period">
                      {t('Гаргасан: {0}', dateTime(Date.parse(r.created_at), r.timezone).slice(0, 16))}
                      {r.schedule_name === null ? '' : t(' · хуваариар')}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </aside>
      <div className="rep-main">
        {error && (
          <div className="nm-notice nm-notice--danger rep-run__notice" role="alert">
            <div>{error}</div>
          </div>
        )}
        {run ? (
          <ReportResult
            key={run.id}
            run={run}
            onCancel={() => void cancel(run)}
            onAgain={() => {
              const next = startFrom(run, new Date());
              select(null);
              setStart(next);
            }}
            onRepeat={() => repeat(run)}
            onError={messageOf}
          />
        ) : runs === null ? (
          // Маягтыг серверт зурахгүй: «Өчигдөр» нь хөтчийн цагаар бодогдоно, серверийн өдөр өөр байж болно.
          <p className="nm-muted units-page__msg" role="status">
            {t('Ачаалж байна…')}
          </p>
        ) : (
          <>
            {id !== null && (
              <div className="nm-notice nm-notice--info rep-run__notice" role="status">
                <div>{t('Энэ тайлан олдсонгүй: хугацаа нь дууссан эсвэл өөр хүний захиалсан тайлан байна.')}</div>
              </div>
            )}
            <NewReport key={start ? 'again' : 'new'} start={start} onCreated={add} onError={messageOf} />
          </>
        )}
      </div>
    </div>
  );
}
