'use client';

// Тайлангийн газрын зураг: бүх машины замын тойм, нэг машиныг ялгаж харах, хүснэгтийн «Байршил»-аас нээсэн цэг.
import { t } from '@/i18n/t';
import type { Map as MlMap, Popup as MlPopup } from 'maplibre-gl';
import dynamic from 'next/dynamic';
import { useCallback, useEffect, useRef, useState } from 'react';
import { COMPARE_COLORS } from '@/track/compare';
import { attachReportLayer, boundsOf, type Shown, type StopHit } from './report-map-layer';
import { dateTime, duration, number } from './report-format';
import { getMap, type ReportMapUnit, type ReportRun } from './reports-api';

const MongoliaMap = dynamic(() => import('@/map/MongoliaMap'), { ssr: false });

export interface Focus {
  at: [number, number];
  name: string;
}
/** Дэвсгэр нь харанхуй горимд ч цайвар: шугамын өнгө нь горимоос хамаарахгүй. */
const ONE_COLOR = '#0b6b61';

export default function ReportMap({
  run,
  focus,
  onError,
}: {
  run: ReportRun;
  focus: Focus | null;
  onError: (err: unknown) => string;
}) {
  const [units, setUnits] = useState<ReportMapUnit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string>('');
  const [map, setMap] = useState<MlMap | null>(null);
  const layer = useRef<ReturnType<typeof attachReportLayer> | null>(null);
  const popup = useRef<MlPopup | null>(null);
  const tz = run.timezone;

  useEffect(() => {
    let cancelled = false;
    getMap(run.id).then(
      (u) => {
        if (!cancelled) setUnits(u);
      },
      (err: unknown) => {
        if (!cancelled) setError(onError(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [run.id, onError]);

  const ready = useCallback(
    (m: MlMap) => {
      const openStop = (s: StopHit): void => {
        void import('maplibre-gl').then(({ Popup }) => {
          const el = document.createElement('div');
          el.className = 'rep-pop';
          for (const [tag, text] of [
            ['strong', s.name],
            ['span', t('Зогссон {0}', duration(s.to - s.from))],
            ['span', `${dateTime(s.from, tz)} – ${dateTime(s.to, tz)}`],
          ] as const) {
            const row = document.createElement(tag);
            row.textContent = text;
            el.append(row);
          }
          popup.current?.remove();
          popup.current = new Popup({ maxWidth: '320px', offset: 10 }).setLngLat(s.at).setDOMContent(el).addTo(m);
        });
      };
      layer.current = attachReportLayer(m, openStop);
      setMap(m);
    },
    [tz],
  );

  const few = (units?.length ?? 0) <= COMPARE_COLORS.length;
  const colorOf = useCallback((i: number): string => (few ? (COMPARE_COLORS[i] ?? ONE_COLOR) : ONE_COLOR), [few]);
  useEffect(() => {
    if (!map || !units) return;
    const list: Shown[] = units
      .map((unit, i) => ({ unit, color: colorOf(i) }))
      .filter((x) => !picked || x.unit.id === picked);
    layer.current?.show(list);
    popup.current?.remove();
    // Хүснэгтээс нээсэн цэгийг машин сонгох хүртэл голд нь байлгана.
    const box = focus && !picked ? null : boundsOf(list.map((x) => x.unit));
    if (box) map.fitBounds(box, { padding: 48, maxZoom: 14, duration: 0 });
  }, [map, units, picked, colorOf, focus]);
  useEffect(() => {
    if (!map) return;
    layer.current?.focus(focus);
    if (focus) map.jumpTo({ center: focus.at, zoom: 13 });
  }, [map, focus]);

  const hidden = (units ?? []).filter((u) => !picked || u.id === picked).reduce((n, u) => n + u.stops_hidden, 0);
  return (
    <div className="rep-map">
      <div className="rep-map__bar">
        {units && few && units.length > 1 ? (
          <div className="rep-map__units" role="group" aria-label={t('Машин')}>
            <button
              type="button"
              className="rep-map__unit"
              aria-pressed={picked === ''}
              onClick={() => {
                setPicked('');
              }}
            >
              {t('Бүгд')}
            </button>
            {units.map((u, i) => (
              <button
                key={u.id}
                type="button"
                className="rep-map__unit"
                aria-pressed={picked === u.id}
                onClick={() => {
                  setPicked(u.id);
                }}
              >
                <i style={{ background: colorOf(i) }} aria-hidden="true" />
                {u.name}
              </button>
            ))}
          </div>
        ) : (
          units &&
          units.length > 1 && (
            <select
              className="nm-select rep-map__select"
              aria-label={t('Машин')}
              value={picked}
              onChange={(e) => {
                setPicked(e.target.value);
              }}
            >
              <option value="">{t('Бүх {0} машин', number(units.length, 0))}</option>
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          )
        )}
        <span className="rep-map__legend nm-muted">
          <span>
            <i className="rep-map__stop" aria-hidden="true" />
            {t('Зогсолт')}
          </span>
          <span>
            <i className="rep-map__gap" aria-hidden="true" />
            {t('Холбоогүй үед (шулуун)')}
          </span>
          {hidden > 0 && <span>{t('Богино {0} зогсолтыг зураагүй', number(hidden, 0))}</span>}
        </span>
      </div>
      {error && (
        <div className="nm-notice nm-notice--danger rep-run__notice" role="alert">
          <div>
            <div className="nm-notice__title">{t('Замыг ачаалж чадсангүй')}</div>
            {error}
          </div>
        </div>
      )}
      <div className="rep-map__canvas">
        <MongoliaMap show3DButton={false} onReady={ready} />
      </div>
    </div>
  );
}
