'use client';
import { useId, useState } from 'react';
import { errorText } from '@/lib/api';
import { searchUnits, type Unit } from './jobs-api';

/**
 * Харилцагчийн машиныг хайж сонгоно. Хайлт бүр аудитад бичигддэг тул үсэг бүрд биш, товчоор хайна.
 * `single` — нэгийг л сонгоно, төхөөрөмжтэй машиныг сонгуулахгүй (оноох үед).
 */
export function UnitPicker({
  tenant,
  value,
  onChange,
  max,
  single = false,
}: {
  tenant: string;
  value: Unit[];
  onChange: (v: Unit[]) => void;
  max: number;
  single?: boolean;
}) {
  const id = useId();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Unit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const search = () => {
    if (q.trim().length < 2) {
      setError('Хоёроос дээш тэмдэгт бичнэ үү');
      return;
    }
    setBusy(true);
    setError(null);
    searchUnits(tenant, q.trim())
      .then(setFound, (err: unknown) => {
        setError(errorText(err));
      })
      .finally(() => {
        setBusy(false);
      });
  };
  const chosen = new Set(value.map((u) => u.id));
  const toggle = (u: Unit) => {
    if (chosen.has(u.id)) onChange(value.filter((x) => x.id !== u.id));
    else if (single) onChange([u]);
    else if (value.length < max) onChange([...value, u]);
  };
  return (
    <div className="nm-field">
      <label className="nm-field__label" htmlFor={id}>
        Машин
      </label>
      <div className="ad-search">
        <input
          id={id}
          className="nm-input"
          type="search"
          maxLength={64}
          placeholder="Нэр эсвэл улсын дугаар"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            // Маягтыг илгээхгүй, хайна.
            e.preventDefault();
            search();
          }}
        />
        <button type="button" className="nm-btn nm-btn--secondary" disabled={busy} onClick={search}>
          {busy ? 'Хайж байна…' : 'Хайх'}
        </button>
      </div>
      {error && (
        <span className="nm-field__error" role="alert">
          {error}
        </span>
      )}
      {found?.length === 0 && <span className="nm-field__hint">Ийм машин олдсонгүй</span>}
      {found && found.length > 0 && (
        <ul className="ad-units">
          {found.map((u) => {
            const taken = single && u.device_identifier !== null;
            return (
              <li key={u.id}>
                <label>
                  <input
                    type={single ? 'radio' : 'checkbox'}
                    className={single ? undefined : 'nm-check'}
                    name={single ? id : undefined}
                    checked={chosen.has(u.id)}
                    disabled={taken || (!single && value.length >= max && !chosen.has(u.id))}
                    onChange={() => {
                      toggle(u);
                    }}
                  />
                  <span>
                    <span className="nm-strong">{u.name}</span>
                    <span className="nm-muted nm-num">
                      {[
                        u.plate_number === u.name ? null : u.plate_number,
                        u.device_identifier ? `төхөөрөмж ${u.device_identifier}` : 'төхөөрөмжгүй',
                      ]
                        .filter(Boolean)
                        .join(', ')}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {found?.length === 50 && <span className="nm-field__hint">Эхний 50-ыг харуулав. Хайлтаа нарийсгана уу</span>}
      {!single && value.length > 0 && (
        <p className="ad-chosen">
          <span className="nm-muted">Сонгосон {value.length}:</span>
          {value.map((u) => (
            <button
              key={u.id}
              type="button"
              className="nm-tag"
              aria-label={`${u.name}: хасах`}
              onClick={() => {
                toggle(u);
              }}
            >
              {u.name} ×
            </button>
          ))}
        </p>
      )}
    </div>
  );
}
