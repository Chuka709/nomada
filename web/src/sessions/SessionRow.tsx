// Нэг нэвтэрсэн төхөөрөмж: өөрийн хуудас, ажилтны цонхонд ижил.
import { t } from '@/i18n/t';
import { whenText } from '@/ui/when';
import { ago } from '@/units/device-api';
import { deviceName, type Session } from './sessions-api';

export function SessionRow({
  s,
  now,
  busy,
  disabled,
  onEnd,
}: {
  s: Session;
  now: number;
  busy: boolean;
  disabled: boolean;
  onEnd: () => void;
}) {
  const name = deviceName(s);
  return (
    <li className="ss-row">
      <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
        {s.mobile ? (
          <path d="M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM10.5 18h3" />
        ) : (
          <path d="M4 5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM9 20h6M12 16v4" />
        )}
      </svg>
      <div className="ss-row__main">
        <div className="ss-row__name">
          {name}
          {s.current && <span className="nm-tag">{t('Энэ төхөөрөмж')}</span>}
        </div>
        <div className="nm-muted">
          {!s.current && <>{t('Сүүлд {0}.', ago(Date.parse(s.last_seen_at), now))} </>}
          {t('Нэвтэрсэн: {0}', whenText(s.started_at, new Date(now)))}
          {s.ip && <>. IP&nbsp;{s.ip}</>}
        </div>
      </div>
      {!s.current && (
        <button
          type="button"
          className="nm-btn nm-btn--secondary nm-btn--sm"
          disabled={disabled}
          aria-label={t('{0}: гаргах', name)}
          onClick={onEnd}
        >
          {busy ? t('Гаргаж байна…#төхөөрөмж') : t('Гаргах')}
        </button>
      )}
    </li>
  );
}
