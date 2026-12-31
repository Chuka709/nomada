'use client';

// Замын ба машины самбарууд дарахад л нээгддэг тул газрын зургийн эхний JS-д орохгүй (docs/15).
import { t } from '@/i18n/t';
import dynamic from 'next/dynamic';

/** Шинэ хувилбар гарсны дараа хуучин хуудаснаас, эсвэл сүлжээгүй үед: газрын зураг хэвээр, самбарын оронд тайлбар. */
function LoadFailed({ onClose }: { onClose: () => void }) {
  return (
    <section className="nm-panel track" role="alert">
      <div className="track__bar">
        <span className="track__status">{t('Самбар ачаалагдсангүй. Хуудсаа шинэчилнэ үү')}</span>
        <button
          type="button"
          className="nm-btn nm-btn--primary nm-btn--sm"
          onClick={() => {
            location.reload();
          }}
        >
          {t('Хуудсыг шинэчлэх')}
        </button>
        <button type="button" className="nm-btn nm-btn--ghost nm-btn--sm" onClick={onClose}>
          {t('Хаах')}
        </button>
      </div>
    </section>
  );
}

export const TrackPanel = dynamic(
  () => import('./TrackPanel').catch((): { default: typeof LoadFailed } => ({ default: LoadFailed })),
  { ssr: false },
);
export const ComparePanel = dynamic(
  () => import('./ComparePanel').catch((): { default: typeof LoadFailed } => ({ default: LoadFailed })),
  { ssr: false },
);
export const UnitPanel = dynamic(
  () => import('@/units/UnitPanel').catch((): { default: typeof LoadFailed } => ({ default: LoadFailed })),
  { ssr: false },
);
