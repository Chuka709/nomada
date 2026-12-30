'use client';
// Геозон үүсгэх/засах самбар. Хэлбэрийг газрын зураг дээр (editor-layer) зурна; төлөв — editorReducer.
import { t as tr } from '@/i18n/t';
import { type SyntheticEvent, useEffect, useId, useReducer, useRef, useState } from 'react';
import { ColorField, GroupsField, LeaveDialog, SizeField } from './fields';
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
import type { EditorProps } from './MapItemsView';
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

const KINDS: Kind[] = ['polygon', 'circle', 'corridor'];

const HINT: Record<Kind, string> = {
  polygon: tr('Газрын зураг дээр дарж булангуудыг тавина. Эхний цэг дээр дарах эсвэл давхар дарахад дуусна.'),
  circle: tr('Газрын зураг дээр дарж төвийг тавина.'),
  corridor: tr('Замын дагуу дарж цэгүүд тавина. Давхар дарахад дуусна.'),
};
const EDIT_HINT: Record<Kind, string> = {
  polygon: tr('Цэгийг чирж зөөнө. Ирмэгийн дунд цэгийг чирэхэд шинэ булан үүснэ. Del — сонгосон цэгийг устгана.'),
  circle: tr('Төвийг чирж зөөнө. Захын цэгийг чирж радиусыг өөрчилнө.'),
  corridor: tr('Цэгийг чирж зөөнө. Дунд цэгийг чирэхэд шинэ цэг үүснэ. Del — сонгосон цэгийг устгана.'),
};

function facts(s: Shape): [string, string][] {
  const first = s.points[0];
  if (s.kind === 'circle') {
    if (!first) return [];
    const ring = circleRing(first, s.radius);
    return [
      [tr('Талбай'), formatArea(Math.PI * s.radius ** 2)],
      [tr('Тойргийн урт'), formatLength(pathLength(ring, false))],
    ];
  }
  if (s.kind === 'corridor') {
    return [
      [tr('Урт'), formatLength(pathLength(s.points, false))],
      [tr('Цэг#булан'), String(s.points.length)],
    ];
  }
  return [
    [tr('Талбай'), formatArea(ringArea(s.points))],
    [tr('Хүрээ'), formatLength(pathLength(s.points, true))],
    [tr('Цэг#булан'), String(s.points.length)],
  ];
}

/** Бичиж байх үед газрын зургийн товчлуур (Del, Ctrl+Z) ажиллахгүй. */
export const typing = (t: EventTarget | null): boolean =>
  t instanceof HTMLElement && t.closest('input, textarea, select, dialog') !== null;

export default function GeofenceEditor({
  item: geofence,
  map,
  groups,
  onCancel,
  onSaved,
  onError,
}: EditorProps<Geofence>) {
  const id = useId();
  const [initial] = useState(() => (geofence ? toShape(geofence) : null));
  // Нүхтэй, олон хэсэгтэй олон өнцөгтийн зөвхөн шинж чанарыг засна.
  const drawable = geofence === null || initial !== null;
  const [state, dispatch] = useReducer(editorReducer, initial, startEditor);
  const { shape, drawing, selected } = state;
  const [name, setName] = useState(geofence?.name ?? '');
  const [color, setColor] = useState(geofence?.color ?? DEFAULT_COLOR);
  const [description, setDescription] = useState(geofence?.description ?? '');
  // Харагдах бүлгүүдийн хүрээнд: бүлэг ачаалагдаагүй бол өөрчлөгдөөгүйд тооцогдоно.
  const [member, setMember] = useState<string[]>(geofence?.groups ?? []);
  const regrouped =
    member.length !== (geofence?.groups?.length ?? 0) || member.some((g) => !geofence?.groups?.includes(g));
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
    regrouped ||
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
    if (n === '') errs.name = tr('Нэр оруулна уу');
    // Зураг хөндөөгүй бол шалгахгүй: сервер зөвшөөрсөн хэлбэртэй геозоны нэр, өнгийг засахад саад болохгүй.
    if (drawable && (initial === null || shape.points !== initial.points)) {
      if (!complete) {
        errs.shape =
          shape.kind === 'polygon'
            ? tr('Газрын зураг дээр дор хаяж 3 цэг тавина уу')
            : shape.kind === 'circle'
              ? tr('Газрын зураг дээр төвийг тавина уу')
              : tr('Газрын зураг дээр дор хаяж 2 цэг тавина уу');
      } else if (shape.kind === 'polygon' && selfIntersects(shape.points)) {
        errs.shape = tr('Хүрээ өөрөө огтлолцсон байна. Огтлолцсон булангуудыг зөөнө үү');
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
        ...(member.length > 0 ? { groups: member } : {}),
      });
    } else {
      const patch: GeofencePatch = {
        ...(n !== geofence.name ? { name: n } : {}),
        ...(color !== (geofence.color ?? DEFAULT_COLOR) ? { color } : {}),
        ...(d !== (geofence.description ?? '') ? { description: d === '' ? null : d } : {}),
        ...(regrouped ? { groups: member } : {}),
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
  return (
    <form className="geo__form" onSubmit={submit} noValidate>
      <header className="geo__head">
        <h1>{geofence ? tr('Геозон засах') : tr('Шинэ геозон')}</h1>
      </header>
      <div className="geo__fields">
        <div className="nm-field">
          <label className="nm-field__label" htmlFor={`${id}-name`}>
            {tr('Нэр')}
          </label>
          <input
            id={`${id}-name`}
            className="nm-input"
            maxLength={200}
            autoFocus
            value={name}
            aria-invalid={errors.name && name.trim() === '' ? true : undefined}
            aria-describedby={errors.name ? `${id}-name-err` : undefined}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
          {errors.name && name.trim() === '' && (
            <span className="nm-field__error" id={`${id}-name-err`}>
              {errors.name}
            </span>
          )}
        </div>

        {geofence === null && (
          <div className="nm-field">
            <span className="nm-field__label" id={`${id}-kind`}>
              {tr('Хэлбэр')}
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
                label={tr('Радиус (м)')}
                value={shape.radius}
                max={MAX_RADIUS}
                onChange={(value) => {
                  dispatch({ type: 'radius', value });
                }}
              />
            )}
            {shape.kind === 'corridor' && (
              <SizeField
                label={tr('Нийт өргөн (м)')}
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
                {tr('Буцаах')}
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
                  {tr('Зурж дуусгах')}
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
                  {tr('Цэг устгах')}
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
              {tr(
                'Энэ геозон олон хэсэгтэй эсвэл дотроо нүхтэй тул хүрээг нь энд засах боломжгүй. Нэр, өнгө, тайлбарыг засна.',
              )}
            </div>
          </div>
        )}

        <ColorField value={color} onChange={setColor} />
        <GroupsField groups={groups} value={member} onChange={setMember} />
        <div className="nm-field">
          <label className="nm-field__label" htmlFor={`${id}-desc`}>
            {tr('Тайлбар')} <span className="nm-opt">{tr('· заавал биш')}</span>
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
          {tr('Болих')}
        </button>
        <button type="submit" className="nm-btn nm-btn--primary" disabled={busy}>
          {busy ? tr('Хадгалж байна…') : tr('Хадгалах')}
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
