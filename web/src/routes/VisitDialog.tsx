// Цэгт ирсэн, явсан цагийг гараар тэмдэглэх, засах.
import { t } from '@/i18n/t';
import { useId, useState } from 'react';
import { localParts, zonedIso } from '@/orders/order-time';
import { useModal } from '@/ui/use-modal';
import { type Route, type RouteStop, setVisit } from './routes-api';

export default function VisitDialog({
  route,
  stop,
  tz,
  onClose,
  onSaved,
  onError,
}: {
  route: Route;
  stop: RouteStop;
  tz: string;
  onClose: () => void;
  onSaved: (r: Route) => void;
  onError: (err: unknown) => string;
}) {
  const [close] = useState(() => onClose);
  const ref = useModal(close);
  const titleId = useId();
  const local = (iso: string | null): string => {
    const p = localParts(iso, tz);
    return p.date && `${p.date}T${p.time}`;
  };
  const [initial] = useState(() => ({
    arrived: local(stop.arrived?.at ?? null),
    departed: local(stop.departed?.at ?? null),
  }));
  const [arrived, setArrived] = useState(() => initial.arrived || local(new Date().toISOString()));
  const [departed, setDeparted] = useState(initial.departed);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Өөрчлөөгүй цагийг секундтэй нь буцаана: GPS-ийн цаг «гараар» болж хувирахгүй.
  const toIso = (v: string, was: string, old: RouteStop['arrived']): string | null => {
    if (v === '') return null;
    if (old && v === was) return old.at;
    const [date = '', time = ''] = v.split('T');
    return zonedIso(date, time.slice(0, 5), tz);
  };
  const save = (a: string, d: string) => {
    const at = toIso(a, initial.arrived, stop.arrived);
    let left = toIso(d, initial.departed, stop.departed);
    // Нэг минутад ирээд явсан: GPS-ийн ирсэн цаг секундтэй, бичсэн цаг секундгүй.
    if (a !== '' && a === d && left && at && left < at) left = at;
    if (left && (!at || left < at)) {
      setError(t('Явсан цаг ирсэн цагаас хойш байх ёстой'));
      return;
    }
    setBusy(true);
    setError(null);
    setVisit(route.id, stop.id, { arrived_at: at, departed_at: left }).then(onSaved, (err: unknown) => {
      setError(onError(err));
      setBusy(false);
    });
  };
  return (
    <dialog ref={ref} className="nm-dialog uf-dialog" aria-labelledby={titleId}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save(arrived, departed);
        }}
      >
        <div className="nm-dialog__body">
          <h2 className="nm-dialog__title" id={titleId}>
            {t('Ирсэн, явсан цаг')}
          </h2>
          <p className="nm-muted">{stop.name ?? stop.address}</p>
          <div className="rt-visit">
            <label className="nm-field">
              <span className="nm-field__label">{t('Ирсэн')}</span>
              <input
                className="nm-input nm-num"
                type="datetime-local"
                required
                value={arrived}
                onChange={(e) => {
                  setArrived(e.target.value);
                }}
              />
            </label>
            <label className="nm-field">
              <span className="nm-field__label">{t('Явсан')}</span>
              <input
                className="nm-input nm-num"
                type="datetime-local"
                value={departed}
                onChange={(e) => {
                  setDeparted(e.target.value);
                }}
              />
              <span className="nm-field__hint">{t('Одоо цэг дээрээ байгаа бол хоосон үлдээнэ')}</span>
            </label>
          </div>
          <p className="nm-muted">{t('Захиалгыг «Хүргэсэн» болгохгүй: захиалга дээр нь тусад нь тэмдэглэнэ.')}</p>
          {error && (
            <p className="nm-field__error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="nm-dialog__footer">
          {stop.arrived && (
            <button
              type="button"
              className="nm-btn nm-btn--ghost rt-clear"
              disabled={busy}
              onClick={() => {
                save('', '');
              }}
            >
              {t('Арилгах')}
            </button>
          )}
          <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
            {t('Болих')}
          </button>
          <button type="submit" className="nm-btn nm-btn--primary" disabled={busy}>
            {t('Хадгалах')}
          </button>
        </div>
      </form>
    </dialog>
  );
}
