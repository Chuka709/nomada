'use client';
// Сүлжээний хамрах хүрээ (M03/M08, ADR-0036): машинууд хаана сүлжээтэй, хаана сүлжээгүй явсан.
import { localeTag, t } from '@/i18n/t';
import type { Map as MlMap, Popup as MlPopup } from 'maplibre-gl';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { GeofencesError } from '@/geofences/geofence-api';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { loadUnitRows } from '@/units/unit-info';
import { UnitRecord } from '@/units/units-list';
import { ListState } from '@/users/ListState';
import {
  boundsOf,
  type Cell,
  type Coverage,
  COVERAGE_DAYS,
  type CoverageDays,
  detailOf,
  LEVELS,
  levelOf,
  loadCoverage,
  share,
} from './coverage-api';
import { attachCoverageLayer } from './coverage-layer';
import { operatorName } from './network-text';

const MongoliaMap = dynamic(() => import('@/map/MongoliaMap'), { ssr: false });
const DAYS: Record<CoverageDays, string> = { 1: t('24 цаг'), 7: t('7 хоног'), 31: t('31 хоног') };
const START_ZOOM = 4.6;

interface Query {
  days: CoverageDays;
  unitId: string;
  now: number;
}
interface Loaded {
  q: Query;
  detail: number;
  data: Coverage;
}
const number = (n: number): string => n.toLocaleString(localeTag());

export default function CoverageView({ unitId }: { unitId: string }) {
  const { block, handle } = useSettingsErrors();
  const [query, setQuery] = useState<Query>({ days: 7, unitId, now: 0 });
  const [detail, setDetail] = useState(detailOf(START_ZOOM));
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const [units, setUnits] = useState<{ id: string; name: string }[]>([]);
  const [map, setMap] = useState<MlMap | null>(null);
  const layer = useRef<ReturnType<typeof attachCoverageLayer> | null>(null);
  const popup = useRef<MlPopup | null>(null);
  const fitted = useRef<Query | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadUnitRows('name,plate_number,type,icon,color', UnitRecord).then(
      (rows) => {
        if (cancelled) return;
        const byName = new Intl.Collator(localeTag(), { numeric: true });
        setUnits(rows.map((r) => ({ id: r.id, name: r.name })).sort((a, b) => byName.compare(a.name, b.name)));
      },
      // Сонголтын жагсаалт гарахгүй ч бүх машины зураг ажиллана.
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    // Томруулахад хугацааны цонх хөдлөхгүй: нэг асуултын хариуг өөр нүдээр л харуулна.
    loadCoverage({ ...query, detail, now: query.now || Date.now() }).then(
      (data) => {
        if (cancelled) return;
        setLoaded({ q: query, detail, data });
        setFailed(null);
        setBusy(false);
      },
      (err: unknown) => {
        if (cancelled) return;
        setFailed({ text: handle(err), forbidden: err instanceof GeofencesError && err.status === 403 });
        setLoaded(null);
        setBusy(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [query, detail, handle]);

  const ready = useCallback((m: MlMap) => {
    layer.current = attachCoverageLayer(m, (cell, at) => {
      void import('maplibre-gl').then(({ Popup }) => {
        popup.current?.remove();
        popup.current = new Popup({ maxWidth: '300px', offset: 6 })
          .setLngLat(at)
          .setDOMContent(cellCard(cell))
          .addTo(m);
      });
    });
    m.on('zoomend', () => {
      setDetail(detailOf(m.getZoom()));
    });
    setMap(m);
  }, []);

  useEffect(() => {
    if (!map) return;
    popup.current?.remove();
    layer.current?.show(loaded?.data.cells ?? []);
    if (!loaded || fitted.current === loaded.q) return;
    const box = boundsOf(loaded.data.cells);
    if (box) map.fitBounds(box, { padding: 48, maxZoom: 13, duration: 0 });
    // Ойртоход нүд жижгэрвэл шинэ нүдээр дахин тааруулна; түвшин тогтсоны дараа хэрэглэгчийн хөдөлгөснийг хөндөхгүй.
    if (!box || detailOf(map.getZoom()) === loaded.detail) fitted.current = loaded.q;
  }, [map, loaded]);

  const ask = (next: Partial<Query>) => {
    setBusy(true);
    setQuery((q) => ({ ...q, ...next, now: Date.now() }));
  };
  const data = loaded?.data ?? null;
  const s = data?.summary;
  const seen = new Set(data?.cells.map(levelOf));

  return (
    <div className="geo">
      <aside className="geo__side cov" aria-label={t('Сүлжээний хамрах хүрээ')} aria-busy={busy}>
        <header className="geo__head">
          <h1>
            <span className="nm-crumbs" aria-label={t('Зам#хуудас')}>
              <Link href="/units">{t('Машинууд')}</Link>
              <span aria-hidden="true">/</span>
            </span>{' '}
            {t('Сүлжээ')}
          </h1>
        </header>
        <div className="cov__filters">
          <div className="nm-segmented" role="group" aria-label={t('Хугацаа')}>
            {COVERAGE_DAYS.map((d) => (
              <button
                key={d}
                type="button"
                aria-pressed={query.days === d}
                onClick={() => {
                  ask({ days: d });
                }}
              >
                {DAYS[d]}
              </button>
            ))}
          </div>
          <select
            className="nm-select"
            aria-label={t('Машин')}
            value={query.unitId}
            onChange={(e) => {
              ask({ unitId: e.target.value });
            }}
          >
            <option value="">{t('Бүх машин')}</option>
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </div>
        <div className="cov__body">
          <ListState
            block={block}
            loading={busy && !data}
            failed={failed}
            forbidden={t('Сүлжээний зургийг байршил харах эрхтэй хүн харна')}
            retry={() => {
              ask({});
            }}
          />
          {!block && data && s && s.points === 0 && (
            <div className="nm-empty">
              <p className="nm-strong">{t('Энэ хугацаанд байршил ирээгүй')}</p>
              <p className="nm-muted">{t('Илүү урт хугацаа эсвэл өөр машин сонгоно уу.')}</p>
            </div>
          )}
          {!block && data && s && s.points > 0 && (
            <>
              <dl className="cov__sum">
                <div>
                  <dt>{t('Дундаж дохио')}</dt>
                  <dd>{s.signal_percent === null ? '—' : `${String(s.signal_percent)}%`}</dd>
                </div>
                <div>
                  <dt>{t('Сүлжээгүй')}</dt>
                  <dd>{s.reported === 0 ? '—' : share(s.no_network, s.reported)}</dd>
                </div>
                <div>
                  <dt>{t('Нөхөж ирсэн')}</dt>
                  <dd>{share(s.late, s.points)}</dd>
                </div>
              </dl>
              <p className="nm-muted cov__note">
                {t('{0} машины {1} цэг.', number(s.units), number(s.points))}{' '}
                {s.reported === 0
                  ? t('Эдгээр төхөөрөмж операторын мэдээлэл илгээдэггүй тул сүлжээгүй байсныг мэдэх боломжгүй.')
                  : t('Нөхөж ирсэн цэгийг төхөөрөмж хадгалж байгаад дараа нь илгээсэн.')}
              </p>
              <h2>{t('Оператор')}</h2>
              <table className="nm-table cov__ops">
                <thead>
                  <tr>
                    <th scope="col">{t('Оператор')}</th>
                    <th scope="col">{t('Төрөл#сүлжээ')}</th>
                    <th scope="col" className="is-num">
                      {t('Дохио')}
                    </th>
                    <th scope="col" className="is-num">
                      {t('Цэг#тоо')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.operators.map((o) => (
                    <tr key={`${o.operator?.code ?? ''}-${o.generation ?? ''}`}>
                      <td>{operatorName(o.operator) ?? <span className="nm-muted">{t('Тодорхойгүй')}</span>}</td>
                      <td>{o.generation?.toUpperCase() ?? <span className="nm-muted">{t('Тодорхойгүй')}</span>}</td>
                      <td className="is-num">
                        {o.signal_percent === null ? (
                          <span className="nm-muted">—</span>
                        ) : (
                          `${String(o.signal_percent)}%`
                        )}
                      </td>
                      <td className="is-num">{number(o.points)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <h2>{t('Зургийн тайлбар')}</h2>
              <ul className="cov__legend">
                {LEVELS.filter((l) => l.key.startsWith('s') || seen.has(l.key)).map((l) => (
                  <li key={l.key}>
                    <i className={l.key === 'none' ? 'is-hatched' : undefined} style={{ backgroundColor: l.color }} />
                    {l.label}
                  </li>
                ))}
              </ul>
              <p className="nm-muted cov__note">
                {data.truncated
                  ? t('Нүд хэт олон тул цэг олонтойг нь харуулав. Хугацааг богиносгож эсвэл нэг машин сонгоно уу.')
                  : t('Зөвхөн таны машин явсан газар. Операторын албан ёсны хамрах хүрээ биш.')}
              </p>
            </>
          )}
        </div>
      </aside>
      <div className="geo__map">
        <MongoliaMap zoom={START_ZOOM} show3DButton={false} onReady={ready} />
      </div>
    </div>
  );
}

function cellCard(c: Cell): HTMLElement {
  const el = document.createElement('div');
  el.className = 'rep-pop';
  const level = LEVELS.find((l) => l.key === levelOf(c));
  for (const [tag, text] of [
    ['strong', level?.label ?? ''],
    ['span', c.signal_percent === null ? '' : t('Дундаж дохио {0}%', String(c.signal_percent))],
    ['span', c.no_network > 0 ? t('Сүлжээгүй {0} цэг', number(c.no_network)) : ''],
    ['span', c.late > 0 ? t('Нөхөж ирсэн {0} цэг', number(c.late)) : ''],
    ['span', t('Нийт {0} цэг, {1} машин', number(c.points), number(c.units))],
  ] as const) {
    if (text === '') continue;
    const row = document.createElement(tag);
    row.textContent = text;
    el.append(row);
  }
  return el;
}
