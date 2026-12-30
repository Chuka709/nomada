'use client';
// Жолоочийг машинд оноох: машин сонгоно, шаардлагатай бол өмнөх цагаар нөхөж бүртгэнэ. Солигдох хүнийг урьдчилж хэлнэ.
import { t } from '@/i18n/t';
import { useEffect, useId, useMemo, useState } from 'react';
import { Dialog } from '@/ui/dialogs';
import { type BriefUnit, listBriefUnits, matchUnits } from '@/units/groups-api';
import { backdate } from './driver-form';
import { type Assigned, assignDriver, type Assignment, currentByUnit, type Driver } from './drivers-api';

const SHOWN = 100;

export default function AssignDialog({
  driver,
  onDone,
  onClose,
  onError,
}: {
  driver: Driver;
  onDone: (a: Assigned) => void;
  onClose: () => void;
  onError: (err: unknown) => string;
}) {
  const id = useId();
  const [units, setUnits] = useState<BriefUnit[] | null>(null);
  const [current, setCurrent] = useState<Map<string, Assignment>>(new Map());
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [past, setPast] = useState(false);
  const [at, setAt] = useState('');
  const [atError, setAtError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let cancelled = false;
    Promise.all([listBriefUnits(), currentByUnit()]).then(
      ([u, c]) => {
        if (cancelled) return;
        setUnits(u);
        setCurrent(c);
      },
      (err: unknown) => {
        if (!cancelled) setError(onError(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [onError]);
  const rows = useMemo(() => matchUnits(units ?? [], q), [units, q]);
  const own = driver.assignment?.unit?.id ?? null;
  const unit = units?.find((u) => u.id === picked);
  const holder = picked ? current.get(picked)?.driver : undefined;

  const submit = () => {
    if (!picked) return;
    let started: string | undefined;
    if (past) {
      const r = backdate(at, new Date());
      if ('error' in r) {
        setAtError(r.error);
        return;
      }
      started = r.iso;
    }
    setBusy(true);
    setError(null);
    assignDriver({ driver_id: driver.id, unit_id: picked, ...(started ? { started_at: started } : {}) }).then(
      onDone,
      (err: unknown) => {
        setError(onError(err));
        setBusy(false);
      },
    );
  };
  return (
    <Dialog title={t('{0}: машин оноох', driver.name)} onClose={onClose}>
      <div className="nm-dialog__body uf-dialog__fields">
        <div className="nm-field">
          <label className="nm-field__label" htmlFor={`${id}-q`}>
            {t('Машин')}
          </label>
          {units === null ? (
            !error && <span className="nm-muted">{t('Ачаалж байна…')}</span>
          ) : (
            <div className="ar-pick__box drv-pick">
              <input
                id={`${id}-q`}
                type="search"
                className="nm-input"
                placeholder={t('Нэр, улсын дугаар')}
                autoFocus
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                }}
              />
              <ul role="radiogroup" aria-label={t('Машин')}>
                {rows.slice(0, SHOWN).map((u) => {
                  const by = current.get(u.id)?.driver;
                  return (
                    <li key={u.id}>
                      <label>
                        <input
                          type="radio"
                          className="nm-check"
                          name={`${id}-unit`}
                          checked={picked === u.id}
                          disabled={u.id === own && !past}
                          onChange={() => {
                            setPicked(u.id);
                          }}
                        />
                        <span>{u.name}</span>
                        <span className="nm-muted">
                          {u.id === own
                            ? t('Одоогийн машин')
                            : (by?.name ?? (u.plate_number === u.name ? '' : u.plate_number))}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              {rows.length === 0 && <p className="nm-muted ar-pick__more">{t('Машин олдсонгүй')}</p>}
              {rows.length > SHOWN && (
                <p className="nm-muted ar-pick__more">
                  {t('Дахиад {0} байна, хайж нарийсгана уу', rows.length - SHOWN)}
                </p>
              )}
            </div>
          )}
        </div>
        <div className="nm-field">
          <label className="drv-past">
            <input
              type="checkbox"
              className="nm-check"
              checked={past}
              onChange={(e) => {
                setPast(e.target.checked);
                setAtError(null);
                if (!e.target.checked && picked === own) setPicked(null);
              }}
            />
            {t('Өмнө эхэлсэн, нөхөж бүртгэнэ')}
          </label>
          {past && (
            <>
              <input
                type="datetime-local"
                className="nm-input nm-num"
                aria-label={t('Эхэлсэн огноо, цаг')}
                value={at}
                aria-invalid={atError ? true : undefined}
                onChange={(e) => {
                  setAt(e.target.value);
                  setAtError(null);
                }}
              />
              {atError ? (
                <span className="nm-field__error" role="alert">
                  {atError}
                </span>
              ) : (
                <span className="nm-field__hint">
                  {t('Энэ цагаас хойшхи {0} болон машины бусад оноолтыг энэ бүртгэл орлоно.', driver.name)}
                </span>
              )}
            </>
          )}
        </div>
        {unit && holder && holder.id !== driver.id && (
          <p className="drv-warn">
            {t('{0} машиныг одоо {1} жолоодож байна. Оноовол {2} чөлөөлөгдөнө.', unit.name, holder.name, holder.name)}
          </p>
        )}
        {error && (
          <p className="nm-field__error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="nm-dialog__footer">
        <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
          {t('Болих')}
        </button>
        <button type="button" className="nm-btn nm-btn--primary" disabled={!picked || busy} onClick={submit}>
          {busy ? t('Оноож байна…') : t('Оноох')}
        </button>
      </div>
    </Dialog>
  );
}
