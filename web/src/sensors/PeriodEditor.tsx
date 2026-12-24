'use client';
// Нэг үеийн тохируулга: хэзээнээс, утгын хүрээ, X/Y хүснэгт (Excel-ээс хуулж болно), муруй.
import { type ClipboardEvent, useState } from 'react';
import { Field } from '@/ui/fields';
import { MAX_POINTS } from './sensor-api';
import { pastedRows, type PeriodErrors, type PeriodForm, type PointRow, toNumber } from './sensor-form';
import { CurveChart } from './SensorCharts';

const BLANK: PointRow = { x: '', y: '' };

export default function PeriodEditor({
  index,
  many,
  value,
  unit,
  errors,
  onChange,
  onRemove,
}: {
  index: number;
  many: boolean;
  value: PeriodForm;
  unit: string;
  errors: PeriodErrors;
  onChange: (v: PeriodForm) => void;
  onRemove: () => void;
}) {
  const [note, setNote] = useState('');
  // Утгаас шууд хамаарвал талбарыг арилгах мөчид хаагдана.
  const [ranged, setRanged] = useState(value.min !== '' || value.max !== '');
  const rows = value.rows;
  const setRows = (next: PointRow[]): void => {
    onChange({ ...value, rows: next });
  };
  const edit = (i: number, patch: Partial<PointRow>): void => {
    setRows(rows.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  };
  const paste = (i: number) => (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData('text');
    if (!/[\t\n;]/.test(text.trim())) return;
    e.preventDefault();
    const got = pastedRows(text);
    if (got.length === 0) {
      setNote('Хуулсан хэсэгт хоёр баганатай тоо олдсонгүй');
      return;
    }
    // Буулгасан мөрөөс доошхийг дарж бичнэ: Excel-ийн адил.
    const next = [...rows.slice(0, i), ...got, ...rows.slice(i + got.length)];
    setNote(
      next.length > MAX_POINTS
        ? `${String(MAX_POINTS)} мөрөөс хэтэрсэн ${String(next.length - MAX_POINTS)} мөр орсонгүй. Цэгээ цөөлнө үү`
        : `${String(got.length)} мөр буулгалаа`,
    );
    setRows(next.slice(0, MAX_POINTS));
  };
  const points = rows
    .map((r) => ({ x: toNumber(r.x), y: toNumber(r.y) }))
    .flatMap((p) => (p.x === null || p.y === null ? [] : [{ x: p.x, y: p.y }]))
    .sort((a, b) => a.x - b.x);
  const drawable = points.length > 1 && points.every((p, i) => i === 0 || p.x !== points[i - 1]?.x);
  const bound = (k: 'min' | 'max', label: string) => (
    <Field label={label} optional>
      {(id) => (
        <input
          id={id}
          className="nm-input nm-num"
          inputMode="decimal"
          value={value[k]}
          aria-invalid={Boolean(errors.range)}
          onChange={(e) => {
            onChange({ ...value, [k]: e.target.value });
          }}
        />
      )}
    </Field>
  );

  return (
    <fieldset className="sn-period">
      {many && (
        <legend>
          {index === 0 ? 'Эхнээс нь' : 'Сольсноос хойш'}
          {index > 0 && (
            <button type="button" className="nm-btn nm-btn--ghost nm-btn--sm" onClick={onRemove}>
              Энэ үеийг хасах
            </button>
          )}
        </legend>
      )}
      {index > 0 && (
        <div className="nm-formgrid">
          <Field label="Сольсон огноо" error={errors.date}>
            {(id, err) => (
              <input
                id={id}
                type="date"
                className="nm-input"
                value={value.date}
                aria-invalid={err}
                onChange={(e) => {
                  onChange({ ...value, date: e.target.value });
                }}
              />
            )}
          </Field>
          <Field label="Цаг">
            {(id) => (
              <input
                id={id}
                type="time"
                className="nm-input"
                value={value.time}
                onChange={(e) => {
                  onChange({ ...value, time: e.target.value });
                }}
              />
            )}
          </Field>
        </div>
      )}
      {rows.length === 0 ? (
        <button
          type="button"
          className="nm-btn nm-btn--secondary"
          onClick={() => {
            setRows([BLANK, BLANK, BLANK]);
          }}
        >
          Хүснэгт оруулах
        </button>
      ) : (
        <div className="sn-calib">
          <div className="sn-table">
            <div className="sn-table__row">
              <span className="nm-field__label">Мэдрэгчийн утга</span>
              <span className="nm-field__label">Бодит утга{unit.trim() && `, ${unit.trim()}`}</span>
              <span />
            </div>
            {rows.map((r, i) => (
              <div key={i} className="sn-table__row">
                {(['x', 'y'] as const).map((k) => (
                  <input
                    key={k}
                    className="nm-input nm-num"
                    inputMode="decimal"
                    aria-label={`${k === 'x' ? 'Мэдрэгчийн' : 'Бодит'} утга, ${String(i + 1)}-р мөр`}
                    aria-invalid={Boolean(errors.table)}
                    value={r[k]}
                    onPaste={k === 'x' ? paste(i) : undefined}
                    onChange={(e) => {
                      setNote('');
                      edit(i, { [k]: e.target.value });
                    }}
                  />
                ))}
                <button
                  type="button"
                  className="nm-btn nm-btn--ghost nm-btn--sm"
                  aria-label={`${String(i + 1)}-р мөрийг хасах`}
                  onClick={() => {
                    setRows(rows.filter((_, k) => k !== i));
                  }}
                >
                  ×
                </button>
              </div>
            ))}
            {errors.table && <span className="nm-field__error">{errors.table}</span>}
            <div className="sn-table__acts">
              {rows.length < MAX_POINTS && (
                <button
                  type="button"
                  className="nm-btn nm-btn--ghost nm-btn--sm"
                  onClick={() => {
                    setRows([...rows, BLANK]);
                  }}
                >
                  Мөр нэмэх
                </button>
              )}
              <button
                type="button"
                className="nm-btn nm-btn--ghost nm-btn--sm"
                onClick={() => {
                  setNote('');
                  setRows([]);
                }}
              >
                Хүснэгтийг арилгах
              </button>
            </div>
            <span className="nm-field__hint" role="status">
              {note || 'Excel-ээс хоёр баганаа хуулж эхний нүдэнд буулгаж болно'}
            </span>
          </div>
          {drawable && <CurveChart table={points} unit={unit.trim()} />}
        </div>
      )}
      <details
        className="sn-range"
        open={ranged || Boolean(errors.range)}
        onToggle={(e) => {
          setRanged(e.currentTarget.open);
        }}
      >
        <summary>Алдаатай утгыг хасах</summary>
        <div className="nm-formgrid">
          {bound('min', 'Үүнээс бага бол хасах')}
          {bound('max', 'Үүнээс их бол хасах')}
        </div>
        {errors.range ? (
          <span className="nm-field__error">{errors.range}</span>
        ) : (
          <span className="nm-field__hint">
            Үржүүлэгч тооцсон, хүснэгтээс өмнөх мэдрэгчийн утгаар. Хасагдсан бичлэг графикт 0 биш, хоосон байна.
          </span>
        )}
      </details>
    </fieldset>
  );
}
