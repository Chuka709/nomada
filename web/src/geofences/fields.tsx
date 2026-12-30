'use client';
// Геозон, цэгийн маягтын нийтлэг хэсэг.
import { t } from '@/i18n/t';
import { type CSSProperties, useId, useState } from 'react';
import { UNIT_COLORS } from '@/ui/unit-visuals';
import { useModal } from '@/ui/use-modal';
import type { GeofenceGroup } from './geofence-groups-api';

const COLOR_KEYS = ['teal', 'blue', 'green', 'yellow', 'orange', 'red', 'purple'];
const COLORS: { hex: string; label: string }[] = UNIT_COLORS.filter((c) => COLOR_KEYS.includes(c.key));

export function ColorField({ value, onChange }: { value: string; onChange: (hex: string) => void }) {
  const id = useId();
  // API-аар өгсөн, жагсаалтад байхгүй өнгийг алдагдуулахгүй.
  const swatches = COLORS.some((c) => c.hex === value)
    ? COLORS
    : [{ hex: value, label: t('Одоогийн өнгө') }, ...COLORS];
  return (
    <div className="nm-field">
      <span className="nm-field__label" id={id}>
        {t('Өнгө')}
      </span>
      <div className="nm-swatches" role="radiogroup" aria-labelledby={id}>
        {swatches.map((c) => (
          <button
            key={c.hex}
            type="button"
            role="radio"
            className="nm-swatch"
            aria-checked={c.hex === value}
            aria-label={c.label}
            title={c.label}
            style={{ '--unit-color': c.hex } as CSSProperties}
            onClick={() => {
              onChange(c.hex);
            }}
          />
        ))}
      </div>
    </div>
  );
}

/** Бүхэл метр. Бичиж байх үед хоосон/буруу утгыг хэлбэрт хэрэглэхгүй; гадагш гарахад одоогийн утга руу буцна. */
export function SizeField({
  label,
  value,
  max,
  onChange,
}: {
  label: string;
  value: number;
  max: number;
  onChange: (v: number) => void;
}) {
  const id = useId();
  const [text, setText] = useState<string | null>(null);
  const invalid = text !== null && !(Number(text) >= 1 && Number(text) <= max);
  return (
    <div className="nm-field">
      <label className="nm-field__label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        type="number"
        className="nm-input nm-num"
        min={1}
        max={max}
        value={text ?? String(Math.round(value))}
        aria-invalid={invalid ? true : undefined}
        onChange={(e) => {
          setText(e.target.value);
          const v = Number(e.target.value);
          if (v >= 1 && v <= max) onChange(v);
        }}
        onBlur={() => {
          setText(null);
        }}
      />
      {invalid && <span className="nm-field__error">{t('1–{0} метр', max)}</span>}
    </div>
  );
}

export function GroupsField({
  groups,
  value,
  onChange,
}: {
  groups: readonly GeofenceGroup[];
  value: readonly string[];
  onChange: (ids: string[]) => void;
}) {
  const id = useId();
  if (groups.length === 0) return null;
  return (
    <div className="nm-field" role="group" aria-labelledby={id}>
      <span className="nm-field__label" id={id}>
        {t('Бүлэг')} <span className="nm-opt">{t('· заавал биш')}</span>
      </span>
      <div className="geo-groups__checks">
        {groups.map((g) => (
          <label key={g.id}>
            <input
              type="checkbox"
              checked={value.includes(g.id)}
              onChange={(e) => {
                onChange(e.target.checked ? [...value, g.id] : value.filter((x) => x !== g.id));
              }}
            />
            {g.name}
          </label>
        ))}
      </div>
    </div>
  );
}

export function LeaveDialog({ onStay, onLeave }: { onStay: () => void; onLeave: () => void }) {
  const [stay] = useState(() => onStay);
  const ref = useModal(stay);
  const titleId = useId();
  return (
    <dialog ref={ref} className="nm-dialog uf-dialog" role="alertdialog" aria-labelledby={titleId}>
      <div className="nm-dialog__body">
        <h2 className="nm-dialog__title" id={titleId}>
          {t('Хадгалаагүй өөрчлөлтөө орхих уу?')}
        </h2>
        <p className="nm-muted">{t('Хадгалаагүй зүйл устана.')}</p>
      </div>
      <div className="nm-dialog__footer">
        <button type="button" className="nm-btn nm-btn--secondary" onClick={onStay} autoFocus>
          {t('Үргэлжлүүлэн засах')}
        </button>
        <button type="button" className="nm-btn nm-btn--danger" onClick={onLeave}>
          {t('Орхих')}
        </button>
      </div>
    </dialog>
  );
}
