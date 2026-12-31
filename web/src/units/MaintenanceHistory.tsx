'use client';
// Нэг машинд хийсэн засварын түүх; андуурч тэмдэглэснийг эндээс буцаана.
import { localeTag, t } from '@/i18n/t';
import { useEffect, useState } from 'react';
import { Confirm } from '@/ui/dialogs';
import { deleteRecord, hoursText, kmText, listRecords, type MaintenanceRecord } from './maintenance-api';

export default function MaintenanceHistory({
  unitId,
  version,
  onChanged,
  onError,
}: {
  unitId: string;
  version: number;
  onChanged: () => void;
  onError: (err: unknown) => string;
}) {
  const [list, setList] = useState<{ data: MaintenanceRecord[]; next: string | null } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<MaintenanceRecord | null>(null);
  useEffect(() => {
    let cancelled = false;
    listRecords(unitId).then(
      (p) => {
        if (cancelled) return;
        setList({ data: p.data, next: p.next_cursor });
        setError('');
      },
      (err: unknown) => {
        if (!cancelled) setError(onError(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [unitId, version, onError]);
  const more = async (from: string) => {
    setBusy(true);
    try {
      const p = await listRecords(unitId, from);
      setList((now) => (now?.next === from ? { data: [...now.data, ...p.data], next: p.next_cursor } : now));
      setError('');
    } catch (err) {
      setError(onError(err));
    }
    setBusy(false);
  };
  return (
    <section className="mnt-history">
      <h2>{t('Хийсэн засвар')}</h2>
      {list === null && !error && <p className="nm-muted">{t('Ачаалж байна…')}</p>}
      {list?.data.length === 0 && <p className="nm-muted">{t('Одоогоор тэмдэглэсэн засвар алга.')}</p>}
      {list && list.data.length > 0 && (
        <ul>
          {list.data.map((r) => (
            <li key={r.id}>
              <span className="nm-num">{r.done_on}</span>
              <span>
                <strong>{r.name}</strong>
                <small className="nm-muted">
                  {[
                    r.used_km === null ? null : kmText(r.used_km),
                    r.used_hours === null ? null : hoursText(r.used_hours),
                    r.cost === null ? null : `${r.cost.toLocaleString(localeTag())} ₮`,
                    r.note,
                  ]
                    .filter((x) => x !== null)
                    .join(' · ')}
                </small>
              </span>
              <button
                type="button"
                className="nm-btn nm-btn--ghost nm-btn--sm"
                aria-label={t('{0}, {1}: тэмдэглэлийг устгах', r.name, r.done_on)}
                onClick={() => {
                  setAsking(r);
                }}
              >
                {t('Устгах')}
              </button>
            </li>
          ))}
        </ul>
      )}
      {list?.next && (
        <button
          type="button"
          className="nm-btn nm-btn--secondary nm-btn--sm"
          disabled={busy}
          onClick={() => void more(list.next ?? '')}
        >
          {t('Дараагийнхыг харах')}
        </button>
      )}
      {error && (
        <p className="nm-field__error" role="alert">
          {error}
        </p>
      )}
      {asking && (
        <Confirm
          title={t('Тэмдэглэлийг устгах уу?')}
          text={t(
            '«{0}», {1}. Хамгийн сүүлийн тэмдэглэл бол тооцоо өмнөх байдалдаа буцна.',
            asking.name,
            asking.done_on,
          )}
          action={t('Устгах')}
          run={() => deleteRecord(asking.id)}
          onDone={() => {
            setAsking(null);
            onChanged();
          }}
          onClose={() => {
            setAsking(null);
          }}
          onError={onError}
        />
      )}
    </section>
  );
}
