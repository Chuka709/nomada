'use client';
// Цэг нэмэх/засах самбар. Байршлыг газрын зураг дээр дарж, чирж эсвэл координат бичиж тавина (геозоны тойргийн
// засварлагчийг ашиглана: төв = байршил, радиус = ирсэнд тооцох зай).
import { t as tr } from '@/i18n/t';
import { type SyntheticEvent, useEffect, useId, useReducer, useRef, useState } from 'react';
import { attachEditorLayer, type EditorLayer } from '@/geofences/editor-layer';
import { editorReducer, startEditor } from '@/geofences/editor-state';
import { ColorField, LeaveDialog, SizeField } from '@/geofences/fields';
import { MAX_RADIUS } from '@/geofences/geofence-api';
import { typing } from '@/geofences/GeofenceEditor';
import { boundsOf, circleRing, DEFAULT_WIDTH } from '@/geofences/geometry';
import type { EditorProps } from '@/geofences/MapItemsView';
import { CustomInput } from '@/ui/CustomInput';
import { customDiff, customPayload, customValues } from '@/units/unit-form';
import { placeFields } from '@/units/unit-fields-api';
import type { FieldDef } from '@/units/units-list';
import {
  createPlace,
  DEFAULT_PLACE_COLOR,
  DEFAULT_PLACE_RADIUS,
  formatCoordinates,
  parseCoordinates,
  type Place,
  type PlaceInput,
  updatePlace,
} from './places-api';

const TEXTS = [
  ['address', tr('Хаяг'), 500],
  ['phone', tr('Утас'), 64],
  ['external_id', tr('Код'), 128],
] as const;
type TextKey = (typeof TEXTS)[number][0] | 'description';

export default function PlaceEditor({ item: place, map, onCancel, onSaved, onError }: EditorProps<Place>) {
  const id = useId();
  const [state, dispatch] = useReducer(editorReducer, null, () =>
    startEditor({
      kind: 'circle',
      points: place ? [[place.location.lon, place.location.lat]] : [],
      radius: place?.radius_m ?? DEFAULT_PLACE_RADIUS,
      width: DEFAULT_WIDTH,
    }),
  );
  const at = state.shape.points[0];
  const [name, setName] = useState(place?.name ?? '');
  const [color, setColor] = useState(place?.color ?? DEFAULT_PLACE_COLOR);
  const [texts, setTexts] = useState<Record<TextKey, string>>({
    address: place?.address ?? '',
    phone: place?.phone ?? '',
    external_id: place?.external_id ?? '',
    description: place?.description ?? '',
  });
  // Бичиж байгаа координат; `null` — газрын зургийн байршлыг харуулна.
  const [coords, setCoords] = useState<string | null>(null);
  const [badCoords, setBadCoords] = useState(false);
  const [errors, setErrors] = useState<{ name?: string; at?: string }>({});
  // Нэмэлт талбар: тодорхойлолт ачаалагдаагүй бол бусад мэдээллийг хадгалж болно, утгууд хэвээр үлдэнэ.
  const [defs, setDefs] = useState<FieldDef[]>([]);
  const [defsFailed, setDefsFailed] = useState(false);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [customErrors, setCustomErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const layer = useRef<EditorLayer | null>(null);

  useEffect(() => {
    let cancelled = false;
    placeFields.list().then(
      (d) => {
        if (!cancelled) setDefs(d);
      },
      () => {
        if (!cancelled) setDefsFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    if (!map) return;
    const l = attachEditorLayer(map, (a) => {
      // Зураг дээр тавьсан байршил буруу бичсэн координатыг орлоно.
      if (a.type === 'add' || a.type === 'move') {
        setCoords(null);
        setBadCoords(false);
      }
      dispatch(a);
    });
    layer.current = l;
    map.doubleClickZoom.disable();
    return () => {
      layer.current = null;
      l.detach();
      map.doubleClickZoom.enable();
    };
  }, [map]);
  useEffect(() => {
    layer.current?.render(state, color);
  }, [map, state, color]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!typing(e.target) && e.code === 'KeyZ' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        dispatch({ type: 'undo' });
      }
    };
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('keydown', key);
    };
  }, []);

  const patch: Partial<PlaceInput> = {
    ...(name.trim() !== (place?.name ?? '') ? { name: name.trim() } : {}),
    ...(color !== (place?.color ?? DEFAULT_PLACE_COLOR) ? { color } : {}),
    ...(at && (at[0] !== place?.location.lon || at[1] !== place.location.lat)
      ? { location: { lat: at[1], lon: at[0] } }
      : {}),
    ...(state.shape.radius !== (place?.radius_m ?? DEFAULT_PLACE_RADIUS) ? { radius_m: state.shape.radius } : {}),
  };
  for (const k of ['address', 'phone', 'external_id', 'description'] as const) {
    const v = texts[k].trim();
    if (v !== (place?.[k] ?? '')) patch[k] = v === '' ? null : v;
  }
  const stored = customValues(place?.custom_fields ?? {}, defs);
  const values = { ...stored, ...typed };
  const custom = customPayload(values, defs);
  const customChanged = customDiff(custom.custom, place ? customPayload(stored, defs).custom : null);
  if (Object.keys(customChanged).length > 0) patch.custom_fields = customChanged;
  const changed = Object.keys(patch).length > 0;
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

  // Бичиж дуусаад л байршлыг тавина: «47.9, 1» зэрэг дундын утга бүрд газрын зураг үсрэхгүй.
  const commitCoords = (text: string) => {
    const p = parseCoordinates(text);
    if (!p) {
      const empty = text.trim() === '';
      setCoords(empty ? null : text);
      setBadCoords(!empty);
      return;
    }
    setCoords(null);
    setBadCoords(false);
    const to: [number, number] = [p.lon, p.lat];
    if (at) {
      dispatch({ type: 'grab' });
      dispatch({ type: 'move', index: 0, at: to });
    } else dispatch({ type: 'add', at: to });
    const b = boundsOf(circleRing(to, Math.max(state.shape.radius, 300)));
    if (b) map?.fitBounds(b, { padding: 80, maxZoom: 16, duration: 600 });
  };

  const submit = (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    const errs: typeof errors = {};
    if (name.trim() === '') errs.name = tr('Нэр оруулна уу');
    if (!at) errs.at = tr('Газрын зураг дээр дарж байршлыг тавина уу');
    setErrors(errs);
    setCustomErrors(custom.errors);
    if (!at || badCoords || Object.keys(errs).length > 0 || Object.keys(custom.errors).length > 0) {
      // Урт маягтад алдаа харагдахгүй үлдэхээс сэргийлнэ.
      const form = e.currentTarget;
      requestAnimationFrame(() => {
        form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      });
      return;
    }
    if (place && !changed) {
      onCancel();
      return;
    }
    const orNull = (k: TextKey): string | null => texts[k].trim() || null;
    setBusy(true);
    setError(null);
    (place
      ? updatePlace(place.id, patch)
      : createPlace({
          name: name.trim(),
          location: { lat: at[1], lon: at[0] },
          radius_m: state.shape.radius,
          external_id: orNull('external_id'),
          address: orNull('address'),
          phone: orNull('phone'),
          description: orNull('description'),
          color,
          ...(patch.custom_fields ? { custom_fields: patch.custom_fields } : {}),
        })
    ).then(onSaved, (err: unknown) => {
      setError(onError(err));
      setBusy(false);
    });
  };

  return (
    <form className="geo__form" onSubmit={submit} noValidate>
      <header className="geo__head">
        <h1>{place ? tr('Цэг засах') : tr('Шинэ цэг')}</h1>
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
        <div className="nm-field">
          <label className="nm-field__label" htmlFor={`${id}-at`}>
            {tr('Байршил (өргөрөг, уртраг)')}
          </label>
          <input
            id={`${id}-at`}
            className="nm-input nm-num"
            placeholder="47.918400, 106.917700"
            value={coords ?? (at ? formatCoordinates({ lat: at[1], lon: at[0] }) : '')}
            aria-invalid={badCoords || (errors.at && !at) ? true : undefined}
            aria-describedby={`${id}-at-hint`}
            onChange={(e) => {
              const text = e.target.value;
              if ((e.nativeEvent as InputEvent).inputType === 'insertFromPaste') commitCoords(text);
              else {
                setCoords(text);
                setBadCoords(false);
              }
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || coords === null) return;
              e.preventDefault();
              commitCoords(coords);
            }}
            onBlur={() => {
              if (coords !== null) commitCoords(coords);
            }}
          />
          <span className={badCoords || (errors.at && !at) ? 'nm-field__error' : 'nm-field__hint'} id={`${id}-at-hint`}>
            {badCoords
              ? tr('Жишээ: 47.918400, 106.917700')
              : errors.at && !at
                ? errors.at
                : at
                  ? tr('Цэгийг чирж зөөнө. Захын цэгийг чирж радиусыг өөрчилнө.')
                  : tr('Газрын зураг дээр дарж тавих эсвэл координат бичнэ.')}
          </span>
        </div>
        <SizeField
          label={tr('Радиус (м) · машин ирсэнд тооцох зай')}
          value={state.shape.radius}
          max={MAX_RADIUS}
          onChange={(value) => {
            dispatch({ type: 'radius', value });
          }}
        />
        {TEXTS.map(([k, label, max]) => (
          <div className="nm-field" key={k}>
            <label className="nm-field__label" htmlFor={`${id}-${k}`}>
              {label} <span className="nm-opt">{tr('· заавал биш')}</span>
            </label>
            <input
              id={`${id}-${k}`}
              className="nm-input"
              type={k === 'phone' ? 'tel' : 'text'}
              maxLength={max}
              value={texts[k]}
              onChange={(e) => {
                setTexts((t) => ({ ...t, [k]: e.target.value }));
              }}
            />
          </div>
        ))}
        {defs.map((d) => (
          <CustomInput
            key={d.key}
            def={d}
            value={values[d.key] ?? ''}
            error={customErrors[d.key]}
            onChange={(v) => {
              setTyped((t) => ({ ...t, [d.key]: v }));
              setCustomErrors((e) => Object.fromEntries(Object.entries(e).filter(([k]) => k !== d.key)));
            }}
          />
        ))}
        {defsFailed && (
          <p className="nm-field__hint">{tr('Нэмэлт талбар ачаалагдсангүй. Бусад мэдээллийг хадгалж болно.')}</p>
        )}
        <ColorField value={color} onChange={setColor} />
        <div className="nm-field">
          <label className="nm-field__label" htmlFor={`${id}-desc`}>
            {tr('Тайлбар')} <span className="nm-opt">{tr('· заавал биш')}</span>
          </label>
          <textarea
            id={`${id}-desc`}
            className="nm-input geo__desc"
            rows={3}
            maxLength={2000}
            value={texts.description}
            onChange={(e) => {
              setTexts((t) => ({ ...t, description: e.target.value }));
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
        <button
          type="button"
          className="nm-btn nm-btn--secondary"
          onClick={() => {
            if (changed) setLeaving(true);
            else onCancel();
          }}
        >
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
