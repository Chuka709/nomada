'use client';
// Баримтын хүснэгт: бүх машины жагсаалт (`showUnit`) ба нэг машины хуудсанд ижил.
import { t } from '@/i18n/t';
import Link from 'next/link';
import { UnitBadge } from '@/ui/UnitBadge';
import type { Editing } from './DocumentDialog';
import { documentName, expiryText, expiryTone, fileSize, fileUrl, type UnitDocument } from './documents-api';
import { iconOf } from './unit-info';

export default function DocumentTable({
  docs,
  showUnit,
  onEdit,
}: {
  docs: readonly UnitDocument[];
  showUnit: boolean;
  onEdit: (e: Editing) => void;
}) {
  return (
    <table className="nm-table docs-table" aria-label={t('Баримт бичиг')}>
      <thead>
        <tr>
          {showUnit && <th scope="col">{t('Машин')}</th>}
          <th scope="col">{t('Баримт')}</th>
          <th scope="col">{t('Дуусах')}</th>
          <th scope="col">{t('Файл')}</th>
          <th scope="col">
            <span className="nm-sr">{t('Үйлдэл')}</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {docs.map((d) => {
          const name = documentName(d);
          const label = `${d.unit.name}, ${name}`;
          return (
            <tr key={d.id} data-state={d.state}>
              {showUnit && (
                <td className="docs-table__unit">
                  <span className="nm-cellmain">
                    <UnitBadge icon={iconOf(d.unit)} color={d.unit.color} size="sm" />
                    <span>
                      <Link className="units-page__name" href={`/units/${d.unit.id}`}>
                        {d.unit.name}
                      </Link>
                      {d.unit.plate_number && d.unit.plate_number !== d.unit.name ? (
                        <small className="nm-num">{d.unit.plate_number}</small>
                      ) : null}
                    </span>
                  </span>
                </td>
              )}
              <td className="docs-table__doc">
                {name}
                {(d.number ?? d.issuer) !== null && (
                  <small className="nm-muted">{[d.number, d.issuer].filter(Boolean).join(' · ')}</small>
                )}
              </td>
              <td className="docs-table__date">
                {d.expires_on && <span className="nm-num">{d.expires_on}</span>}
                <span className={`nm-tag${expiryTone(d.state)}`}>{expiryText(d)}</span>
              </td>
              <td className="docs-table__files">
                {d.files.map((f, i) => {
                  const pdf = f.content_type === 'application/pdf';
                  return (
                    <a
                      key={f.id}
                      href={fileUrl(d.id, f.id)}
                      {...(pdf ? { download: `${label}.pdf` } : { target: '_blank', rel: 'noreferrer' })}
                      title={fileSize(f.size_bytes)}
                      aria-label={`${label}: ${pdf ? t('PDF татах') : t('зураг нээх')}, ${String(i + 1)}`}
                    >
                      {pdf ? 'PDF' : t('Зураг')}
                    </a>
                  );
                })}
              </td>
              <td>
                <span className="ar-units__acts">
                  {(d.state === 'expired' || d.state === 'expiring') && (
                    <button
                      type="button"
                      className="nm-btn nm-btn--secondary nm-btn--sm"
                      aria-label={t('{0}: сунгах', label)}
                      onClick={() => {
                        onEdit({ what: 'renew', doc: d });
                      }}
                    >
                      {t('Сунгах')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="nm-btn nm-btn--ghost nm-btn--sm"
                    aria-label={t('{0}: засах', label)}
                    onClick={() => {
                      onEdit({ what: 'edit', doc: d });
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
