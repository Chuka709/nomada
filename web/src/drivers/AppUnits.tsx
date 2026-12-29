'use client';
// Жолооч аппаасаа өөрөө сонгож болох машин. Анхнаасаа хоосон: зөвхөн диспетчер онооно.
import { useCallback, useEffect, useState } from 'react';
import { PickList, type PickOption } from '@/alerts/PickList';
import { Dialog } from '@/ui/dialogs';
import { listBriefUnits } from '@/units/groups-api';
import { type AppUnits as Choice, choiceText, getAppUnits, MAX_APP_UNITS, setAppUnits } from './app-units-api';
import type { Driver } from './drivers-api';

export default function AppUnits({
  driver,
  canManage,
  onError,
}: {
  driver: Driver;
  canManage: boolean;
  onError: (err: unknown) => string;
}) {
  const [choice, setChoice] = useState<Choice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const { id } = driver;
  useEffect(() => {
    let cancelled = false;
    getAppUnits(id).then(
      (c) => {
        if (!cancelled) setChoice(c);
      },
      (err: unknown) => {
        if (!cancelled) setError(onError(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [id, onError]);
  if (error) {
    return (
      <p className="nm-field__error" role="alert">
        {error}
      </p>
    );
  }
  if (!choice) return null;
  const text = choiceText(choice);
  return (
    <div className="drv-unit drv-choice">
      <div className="drv-app">
        <b>{text.title}</b>
        <small className="nm-muted">{text.detail}</small>
      </div>
      {canManage && (
        <button
          type="button"
          className="nm-btn nm-btn--secondary nm-btn--sm"
          onClick={() => {
            setOpen(true);
          }}
        >
          Сонгох
        </button>
      )}
      {open && (
        <ChoiceDialog
          driver={driver}
          value={choice}
          onError={onError}
          onClose={() => {
            setOpen(false);
          }}
          onDone={(c) => {
            setChoice(c);
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}

function ChoiceDialog({
  driver,
  value,
  onDone,
  onClose,
  onError,
}: {
  driver: Driver;
  value: Choice;
  onDone: (c: Choice) => void;
  onClose: () => void;
  onError: (err: unknown) => string;
}) {
  const [options, setOptions] = useState<PickOption[] | null>(null);
  const [ids, setIds] = useState(() => value.data.map((u) => u.id));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(
    () =>
      listBriefUnits().then((units) =>
        units.map((u) => ({
          id: u.id,
          name: u.name,
          ...(u.plate_number && u.plate_number !== u.name ? { note: u.plate_number } : {}),
        })),
      ),
    [],
  );
  useEffect(() => {
    let cancelled = false;
    load().then(
      (o) => {
        if (!cancelled) setOptions(o);
      },
      (err: unknown) => {
        if (!cancelled) setError(onError(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [load, onError]);
  return (
    <Dialog title={`${driver.name}: аппаас сонгох машин`} onClose={onClose}>
      <div className="nm-dialog__body uf-dialog__fields">
        <p className="nm-muted">
          Жолооч эдгээрээс аль машинд суусан, буусан гэдгээ утаснаасаа бүртгэнэ. Ганц машинтай бол нэвтрэхэд нь
          автоматаар онооно. Суусан машиныхаа маршрут, харилцагчийн утас, хаягийг харна.
        </p>
        <PickList
          label="Машин"
          options={options}
          value={ids}
          max={MAX_APP_UNITS}
          empty="Машин бүртгээгүй"
          onChange={setIds}
        />
        {value.hidden > 0 && (
          <p className="nm-muted">Танд харагдахгүй {value.hidden} машин зөвшөөрөгдсөн хэвээр үлдэнэ.</p>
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
        <button
          type="button"
          className="nm-btn nm-btn--primary"
          disabled={busy || options === null}
          onClick={() => {
            setBusy(true);
            setError(null);
            setAppUnits(driver.id, ids).then(onDone, (err: unknown) => {
              setError(onError(err));
              setBusy(false);
            });
          }}
        >
          {busy ? 'Хадгалж байна…' : 'Хадгалах'}
        </button>
      </div>
    </Dialog>
  );
}
