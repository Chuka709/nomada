'use client';
// Жолоочийг машинд оноох: машин сонгоно, шаардлагатай бол өмнөх цагаар нөхөж бүртгэнэ. Солигдох хүнийг урьдчилж хэлнэ.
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
    <Dialog title={`${driver.name}: машин оноох`} onClose={onClose}>
      <div className="nm-dialog__body uf-dialog__fields">
        <div className="nm-field">
          <label className="nm-field__label" htmlFor={`${id}-q`}>
            Машин
          </label>
          {units === null ? (
            !error && <span className="nm-muted">Ачаалж байна…</span>
          ) : (
            <div className="ar-pick__box drv-pick">
              <input
                id={`${id}-q`}
                type="search"
                className="nm-input"
                placeholder="Нэр, улсын дугаар"
                autoFocus
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                }}
              />
              <ul role="radiogroup" aria-label="Машин">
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
                            ? 'Одоогийн машин'
                            : (by?.name ?? (u.plate_number === u.name ? '' : u.plate_number))}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              {rows.length === 0 && <p className="nm-muted ar-pick__more">Машин олдсонгүй</p>}
              {rows.length > SHOWN && (
                <p className="nm-muted ar-pick__more">Дахиад {rows.length - SHOWN} байна, хайж нарийсгана уу</p>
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
            Өмнө эхэлсэн, нөхөж бүртгэнэ
          </label>
          {past && (
            <>
              <input
                type="datetime-local"
                className="nm-input nm-num"
                aria-label="Эхэлсэн огноо, цаг"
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
                  Энэ цагаас хойшхи {driver.name} болон машины бусад оноолтыг энэ бүртгэл орлоно.
                </span>
              )}
            </>
          )}
        </div>
        {unit && holder && holder.id !== driver.id && (
          <p className="nm-notice nm-notice--warning">
            <span>
              {unit.name} машиныг одоо {holder.name} жолоодож байна. Оноовол {holder.name} чөлөөлөгдөнө.
            </span>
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
          Болих
        </button>
        <button type="button" className="nm-btn nm-btn--primary" disabled={!picked || busy} onClick={submit}>
          {busy ? 'Оноож байна…' : 'Оноох'}
        </button>
      </div>
    </Dialog>
  );
}
