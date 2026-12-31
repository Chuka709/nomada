'use client';
// Засварын төлөвлөгөөний хүснэгт: хэтэрсэн нь эхэндээ, давтамж бүрийн явц.
import { t } from '@/i18n/t';
import Link from 'next/link';
import { UnitBadge } from '@/ui/UnitBadge';
import { caution, intervalText, type MaintenancePlan, measures, STATE_LABEL, stateTone } from './maintenance-api';
import { iconOf } from './unit-info';

export default function MaintenanceTable({
  plans,
  showUnit,
  onDone,
  onEdit,
}: {
  plans: readonly MaintenancePlan[];
  showUnit: boolean;
  onDone: (p: MaintenancePlan) => void;
  onEdit: (p: MaintenancePlan) => void;
}) {
  return (
    <table className="nm-table docs-table mnt-table" aria-label={t('Засвар үйлчилгээ')}>
      <thead>
        <tr>
          {showUnit && <th scope="col">{t('Машин')}</th>}
          <th scope="col">{t('Засвар#машин')}</th>
          <th scope="col">{t('Явц#засвар')}</th>
          <th scope="col">{t('Төлөв')}</th>
          <th scope="col">
            <span className="nm-sr">{t('Үйлдэл')}</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {plans.map((p) => {
          const label = `${p.unit.name}, ${p.name}`;
          const warn = caution(p);
          return (
            <tr key={p.id} data-state={p.state}>
              {showUnit && (
                <td>
                  <span className="nm-cellmain">
                    <UnitBadge icon={iconOf(p.unit)} color={p.unit.color} size="sm" />
                    <span>
                      <Link className="units-page__name" href={`/units/maintenance?unit=${p.unit.id}`}>
                        {p.unit.name}
                      </Link>
                      {p.unit.plate_number && p.unit.plate_number !== p.unit.name ? (
                        <small className="nm-num">{p.unit.plate_number}</small>
                      ) : null}
                    </span>
                  </span>
                </td>
              )}
              <td className="docs-table__doc">
                {p.name}
                <small className="nm-muted">
                  {t('Давтамж: {0}', intervalText(p))} · {t('сүүлд {0}', p.done_on)}
                </small>
              </td>
              <td className="mnt-table__use">
                {measures(p).map((m) => (
                  <span key={m.key} className="mnt-use" data-full={m.part >= 1}>
                    <span className="nm-num">{m.text}</span>
                    <progress max={1} value={m.part} aria-hidden="true" />
                  </span>
                ))}
                {warn && <small className="nm-muted">{warn}</small>}
              </td>
              <td>
                <span className={`nm-tag${stateTone(p.state)}`}>{STATE_LABEL[p.state]}</span>
              </td>
              <td>
                <span className="ar-units__acts">
                  <button
                    type="button"
                    className="nm-btn nm-btn--secondary nm-btn--sm"
                    aria-label={t('{0}: хийсэн', label)}
                    onClick={() => {
                      onDone(p);
                    }}
                  >
                    {t('Хийсэн#засвар')}
                  </button>
                  <button
                    type="button"
                    className="nm-btn nm-btn--ghost nm-btn--sm"
                    aria-label={t('{0}: засах', label)}
                    onClick={() => {
                      onEdit(p);
                    }}
                  >
                    {t('Засах')}
                  </button>
                </span>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
