'use client';
// Геозон үүсгэх/засах самбар. Хэлбэрийг газрын зураг дээр (editor-layer) зурна; төлөв — editorReducer.
import type { Map as MlMap } from 'maplibre-gl';
import { type CSSProperties, type SyntheticEvent, useEffect, useId, useReducer, useRef, useState } from 'react';
import { UNIT_COLORS } from '@/ui/unit-visuals';
import { useModal } from '@/ui/use-modal';
import {
  createGeofence,
  DEFAULT_COLOR,
  type Geofence,
  type GeofencePatch,
  KIND_LABEL,
  type Kind,
  MAX_RADIUS,
  MAX_WIDTH,
  updateGeofence,
} from './geofence-api';
import { attachEditorLayer, type EditorLayer } from './editor-layer';
import { editorReducer, minPoints, startEditor } from './editor-state';
import {
  circleRing,
  formatArea,
  formatLength,
  pathLength,
  ringArea,
  selfIntersects,
  type Shape,
  toGeometry,
  toShape,
} from './geometry';

const COLOR_KEYS = ['teal', 'blue', 'green', 'yellow', 'orange', 'red', 'purple'];
const COLORS = UNIT_COLORS.filter((c) => COLOR_KEYS.includes(c.key));
const KINDS: Kind[] = ['polygon', 'circle', 'corridor'];

const HINT: Record<Kind, string> = {
  polygon: 'Газрын зураг дээр дарж булангуудыг тавина. Эхний цэг дээр дарах эсвэл давхар дарахад дуусна.',
  circle: 'Газрын зураг дээр дарж төвийг тавина.',
  corridor: 'Замын дагуу дарж цэгүүд тавина. Давхар дарахад дуусна.',
};
const EDIT_HINT: Record<Kind, string> = {
  polygon: 'Цэгийг чирж зөөнө. Ирмэгийн дунд цэгийг чирэхэд шинэ булан үүснэ. Del — сонгосон цэгийг устгана.',
  circle: 'Төвийг чирж зөөнө. Захын цэгийг чирж радиусыг өөрчилнө.',
  corridor: 'Цэгийг чирж зөөнө. Дунд цэгийг чирэхэд шинэ цэг үүснэ. Del — сонгосон цэгийг устгана.',
};

function facts(s: Shape): [string, string][] {
  const first = s.points[0];
  if (s.kind === 'circle') {
    if (!first) return [];
    const ring = circleRing(first, s.radius);
    return [
      ['Талбай', formatArea(Math.PI * s.radius ** 2)],
      ['Тойргийн урт', formatLength(pathLength(ring, false))],
    ];
  }
  if (s.kind === 'corridor') {
    return [
      ['Урт', formatLength(pathLength(s.points, false))],
      ['Цэг', String(s.points.length)],
    ];
  }
  return [
    ['Талбай', formatArea(ringArea(s.points))],
    ['Хүрээ', formatLength(pathLength(s.points, true))],
    ['Цэг', String(s.points.length)],
  ];
}

const typing = (t: EventTarget | null): boolean =>
  t instanceof HTMLElement && t.closest('input, textarea, select, dialog') !== null;

export default function GeofenceEditor({
  geofence,
  map,
  onCancel,
  onSaved,
  onError,
}: {
  geofence: Geofence | null;
  map: MlMap | null;
  onCancel: () => void;
  onSaved: (g: Geofence) => void;
  onError: (err: unknown) => string;
}) {
  const id = useId();
  const [initial] = useState(() => (geofence ? toShape(geofence) : null));
  // Нүхтэй, олон хэсэгтэй олон өнцөгтийн зөвхөн шинж чанарыг засна.
  const drawable = geofence === null || initial !== null;
  const [state, dispatch] = useReducer(editorReducer, initial, startEditor);
  const { shape, drawing, selected } = state;
  const [name, setName] = useState(geofence?.name ?? '');
  const [color, setColor] = useState(geofence?.color ?? DEFAULT_COLOR);
  const [description, setDescription] = useState(geofence?.description ?? '');
  const [errors, setErrors] = useState<{ name?: string; shape?: string }>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const layer = useRef<EditorLayer | null>(null);

  useEffect(() => {
    if (!map || !drawable) return;
    const l = attachEditorLayer(map, dispatch);
    layer.current = l;
    map.doubleClickZoom.disable();
    return () => {
      layer.current = null;
      l.detach();
      map.doubleClickZoom.enable();
    };
  }, [map, drawable]);
  useEffect(() => {
    layer.current?.render(state, color);
  }, [map, drawable, state, color]);

  const changed =
    state.past.length > 0 ||
    name.trim() !== (geofence?.name ?? '') ||
    color !== (geofence?.color ?? DEFAULT_COLOR) ||
    description.trim() !== (geofence?.description ?? '');

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (typing(e.target)) return;
      if (e.code === 'KeyZ' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        dispatch({ type: 'undo' });
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selected !== null) {
        e.preventDefault();
        dispatch({ type: 'remove', index: selected });
      } else if (e.key === 'Enter' && drawing && !(e.target instanceof HTMLButtonElement)) {
        dispatch({ type: 'finish' });
      }
    };
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('keydown', key);
    };
  }, [selected, drawing]);
  useEffect(() => {
    if (!changed) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
    };
  }, [changed]);

  const complete = shape.points.length >= minPoints(shape.kind);
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    const n = name.trim();
    const errs: typeof errors = {};
    if (n === '') errs.name = 'Нэр оруулна уу';
    // Зураг хөндөөгүй бол шалгахгүй: сервер зөвшөөрсөн хэлбэртэй геозоны нэр, өнгийг засахад саад болохгүй.
    if (drawable && (initial === null || shape.points !== initial.points)) {
      if (!complete) {
        errs.shape =
          shape.kind === 'polygon'
            ? 'Газрын зураг дээр дор хаяж 3 цэг тавина уу'
            : shape.kind === 'circle'
              ? 'Газрын зураг дээр төвийг тавина уу'
              : 'Газрын зураг дээр дор хаяж 2 цэг тавина уу';
      } else if (shape.kind === 'polygon' && selfIntersects(shape.points)) {
        errs.shape = 'Хүрээ өөрөө огтлолцсон байна. Огтлолцсон булангуудыг зөөнө үү';
      }
    }
    setErrors(errs);
    if (Object.keys(errs).length > 0) return;

    const d = description.trim();
    const size = {
      ...(shape.kind === 'circle' ? { radius_m: shape.radius } : {}),
      ...(shape.kind === 'corridor' ? { width_m: shape.width } : {}),
    };
    let request: Promise<Geofence>;
    if (geofence === null) {
      request = createGeofence({
        name: n,
        kind: shape.kind,
        geometry: toGeometry(shape),
        ...size,
        color,
        description: d === '' ? null : d,
      });
    } else {
      const patch: GeofencePatch = {
        ...(n !== geofence.name ? { name: n } : {}),
        ...(color !== (geofence.color ?? DEFAULT_COLOR) ? { color } : {}),
        ...(d !== (geofence.description ?? '') ? { description: d === '' ? null : d } : {}),
        ...(initial && shape.points !== initial.points ? { geometry: toGeometry(shape) } : {}),
        ...(initial && (shape.radius !== initial.radius || shape.width !== initial.width) ? size : {}),
      };
      if (Object.keys(patch).length === 0) {
        onCancel();
        return;
      }
      request = updateGeofence(geofence.id, patch);
    }
    setBusy(true);
    setError(null);
    request.then(onSaved, (err: unknown) => {
      setError(onError(err));
      setBusy(false);
    });
  };

  const cancel = () => {
    if (changed) setLeaving(true);
    else onCancel();
  };
  const swatches = COLORS.some((c) => c.hex === color)
    ? COLORS.map((c) => ({ hex: c.hex, label: c.label }))
    : [{ hex: color, label: 'Одоогийн өнгө' }, ...COLORS.map((c) => ({ hex: c.hex, label: c.label }))];

  return (
    <form className="geo__form" onSubmit={submit} noValidate>
      <header className="geo__head">
        <h1>{geofence ? 'Геозон засах' : 'Шинэ геозон'}</h1>
      </header>
      <div className="geo__fields">
        <div className="nm-field">
          <label className="nm-field__label" htmlFor={`${id}-name`}>
            Нэр
          </label>
          <input
            id={`${id}-name`}
            className="nm-input"
            maxLength={200}
            autoFocus
            value={name}
            aria-invalid={errors.name ? true : undefined}
            aria-describedby={errors.name ? `${id}-name-err` : undefined}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
          {errors.name && (
            <span className="nm-field__error" id={`${id}-name-err`}>
              {errors.name}
            </span>
          )}
        </div>

        {geofence === null && (
          <div className="nm-field">
            <span className="nm-field__label" id={`${id}-kind`}>
              Хэлбэр
            </span>
            <div className="nm-segmented" role="group" aria-labelledby={`${id}-kind`}>
              {KINDS.map((k) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={shape.kind === k}
                  onClick={() => {
                    dispatch({ type: 'kind', kind: k });
                  }}
                >
                  {KIND_LABEL[k]}
                </button>
              ))}
            </div>
          </div>
        )}

        {drawable ? (
          <>
            {shape.kind === 'circle' && (
              <SizeField
                label="Радиус (м)"
                value={shape.radius}
                max={MAX_RADIUS}
                onChange={(value) => {
                  dispatch({ type: 'radius', value });
                }}
              />
            )}
            {shape.kind === 'corridor' && (
              <SizeField
                label="Нийт өргөн (м)"
                value={shape.width}
                max={MAX_WIDTH}
                onChange={(value) => {
                  dispatch({ type: 'width', value });
                }}
              />
            )}
            {complete && (
              <dl className="geo__facts nm-num">
                {facts(shape).map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
            )}
            <p className="nm-field__hint">{drawing ? HINT[shape.kind] : EDIT_HINT[shape.kind]}</p>
            <div className="geo__actions">
              <button
                type="button"
                className="nm-btn nm-btn--secondary nm-btn--sm"
                disabled={state.past.length === 0}
                title="Ctrl+Z"
                onClick={() => {
                  dispatch({ type: 'undo' });
                }}
              >
                Буцаах
              </button>
              {drawing && shape.kind !== 'circle' && (
                <button
                  type="button"
                  className="nm-btn nm-btn--secondary nm-btn--sm"
                  disabled={!complete}
                  onClick={() => {
                    dispatch({ type: 'finish' });
                  }}
                >
                  Зурж дуусгах
                </button>
              )}
              {!drawing && selected !== null && shape.kind !== 'circle' && (
                <button
                  type="button"
                  className="nm-btn nm-btn--ghost nm-btn--sm geo__del"
                  disabled={shape.points.length <= minPoints(shape.kind)}
                  onClick={() => {
                    dispatch({ type: 'remove', index: selected });
                  }}
                >
                  Цэг устгах
                </button>
              )}
            </div>
            {errors.shape && (
              <p className="nm-field__error" role="alert">
                {errors.shape}
              </p>
            )}
          </>
        ) : (
          <div className="nm-notice nm-notice--info">
            <div>
              Энэ геозон олон хэсэгтэй эсвэл дотроо нүхтэй тул хүрээг нь энд засах боломжгүй. Нэр, өнгө, тайлбарыг
              засна.
            </div>
          </div>
        )}

        <div className="nm-field">
          <span className="nm-field__label" id={`${id}-color`}>
            Өнгө
          </span>
          <div className="nm-swatches" role="radiogroup" aria-labelledby={`${id}-color`}>
            {swatches.map((c) => (
              <button
                key={c.hex}
                type="button"
                role="radio"
                className="nm-swatch"
                aria-checked={c.hex === color}
                aria-label={c.label}
                title={c.label}
                style={{ '--unit-color': c.hex } as CSSProperties}
                onClick={() => {
                  setColor(c.hex);
                }}
              />
            ))}
          </div>
        </div>
        <div className="nm-field">
          <label className="nm-field__label" htmlFor={`${id}-desc`}>
            Тайлбар <span className="nm-opt">· заавал биш</span>
          </label>
          <textarea
            id={`${id}-desc`}
            className="nm-input geo__desc"
            rows={3}
            maxLength={2000}
            value={description}
            onChange={(e) => {
              setDescription(e.target.value);
            }}
          />
        </div>
        {error && (
          <p className="nm-field__error" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer className="geo__foot">
        <button type="button" className="nm-btn nm-btn--secondary" onClick={cancel}>
          Болих
        </button>
        <button type="submit" className="nm-btn nm-btn--primary" disabled={busy}>
          {busy ? 'Хадгалж байна…' : 'Хадгалах'}
        </button>
      </footer>
      {leaving && (
        <LeaveDialog
          onStay={() => {
            setLeaving(false);
          }}
          onLeave={onCancel}
        />
      )}
    </form>
  );
}

/** Бүхэл метр. Бичиж байх үед хоосон/буруу утгыг хэлбэрт хэрэглэхгүй; гадагш гарахад одоогийн утга руу буцна. */
function SizeField({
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
      {invalid && <span className="nm-field__error">1–{max} метр</span>}
    </div>
  );
}

function LeaveDialog({ onStay, onLeave }: { onStay: () => void; onLeave: () => void }) {
  const [stay] = useState(() => onStay);
  const ref = useModal(stay);
  const titleId = useId();
  return (
    <dialog ref={ref} className="nm-dialog uf-dialog" role="alertdialog" aria-labelledby={titleId}>
      <div className="nm-dialog__body">
        <h2 className="nm-dialog__title" id={titleId}>
          Хадгалаагүй өөрчлөлтөө орхих уу?
        </h2>
        <p className="nm-muted">Зурсан хэлбэр, бичсэн мэдээлэл устана.</p>
      </div>
      <div className="nm-dialog__footer">
        <button type="button" className="nm-btn nm-btn--secondary" onClick={onStay} autoFocus>
          Үргэлжлүүлэн засах
        </button>
        <button type="button" className="nm-btn nm-btn--danger" onClick={onLeave}>
          Орхих
        </button>
      </div>
    </dialog>
  );
}
