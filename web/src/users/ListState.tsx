import { t } from '@/i18n/t';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import type { TenantBlock } from '@/units/load-states';

/** Ачаалж буй, алдаатай, эрхгүй, гацсан төлөв. */
export function ListState({
  block,
  loading,
  failed,
  forbidden,
  retry,
}: {
  block: TenantBlock | null;
  loading: boolean;
  failed: { text: string; forbidden: boolean } | null;
  forbidden: string;
  retry: () => void;
}) {
  if (block) return <TenantBlockedNotice block={block} />;
  if (failed) {
    return (
      <div className="nm-empty" role="alert">
        <p>{failed.forbidden ? forbidden : failed.text}</p>
        {!failed.forbidden && (
          <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" onClick={retry}>
            {t('Дахин оролдох')}
          </button>
        )}
      </div>
    );
  }
  return loading ? <p className="nm-muted">{t('Ачаалж байна…')}</p> : null;
}
