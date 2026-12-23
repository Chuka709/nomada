'use client';

// Тохиргоо → Машины/Жолоочийн/Цэгийн нэмэлт талбар (дизайн систем: CustomFields, ScreenSettings). Жагсаах, нэмэх, засах, дараалал солих,
// устгах. Засах эрхгүй (машин — units.configure, цэг — geofences.edit,
// жолооч — drivers.manage) хэрэглэгч зөвхөн харна. Түлхүүр, төрөл үүсгэсний дараа өөрчлөгдөхгүй.
import { type SyntheticEvent, useCallback, useEffect, useId, useState } from 'react';
import { loadDriverAccess } from '@/drivers/drivers-api';
import { canEditGeofences } from '@/geofences/geofence-api';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { toLogin } from '@/shell/to-login';
import { useModal } from '@/ui/use-modal';
import { type TenantBlock, TenantBlockedError } from '@/units/load-states';
import { canConfigureUnits } from '@/units/unit-form';
import {
  driverFields,
  FIELD_TYPE_LABEL,
  type FieldsApi,
  FieldsError,
  KEY_RE,
  LIST_COLUMNS,
  MAX_FIELDS,
  MAX_OPTIONS,
  parseOptions,
  placeFields,
  reorder,
  suggestKey,
  unitFields,
} from '@/units/unit-fields-api';
import type { FieldDef } from '@/units/units-list';

type Load =
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'blocked'; block: TenantBlock }
  | { state: 'ready' };
type Editing = { mode: 'new' } | { mode: 'edit'; def: FieldDef } | { mode: 'delete'; def: FieldDef } | null;

const TYPES = Object.keys(FIELD_TYPE_LABEL) as FieldDef['type'][];

interface Kind {
  api: FieldsApi;
  canEdit: () => Promise<boolean>;
  title: string;
  intro: string;
  /** Жагсаалтад багана болох эхний талбарын тоо (0 — багана болохгүй). */
  columns: number;
  example: string;
  emptyHint: string;
  readOnlyHint: string;
  deleteHint: string;
  keyHint: string;
  typeHint: string;
  staleHint: string;
}
const KINDS = {
  unit: {
    api: unitFields,
    canEdit: () => canConfigureUnits(),
    title: 'Машины нэмэлт талбар',
    intro: `Байгууллагын өөрийн мэдээлэл — хариуцсан компани, гэрээ, даатгал гэх мэт. Машин бүртгэх маягтад гарч, эхний ${String(LIST_COLUMNS)} нь машинуудын жагсаалтад багана болно.`,
    columns: LIST_COLUMNS,
    example: 'Хариуцсан компани',
    emptyHint: '«Талбар нэмэх» товчоор жишээ нь «Хариуцсан компани» эсвэл «Даатгал дуусах» талбар үүсгэнэ үү.',
    readOnlyHint: 'Байгууллагын эзэн эсвэл паркийн менежер талбар нэмж болно.',
    deleteHint: 'Бүх машинаас энэ талбарын утга хамт устна. Буцаах боломжгүй.',
    keyHint: 'API ба CSV импортод. Нэрээс автоматаар',
    typeHint: 'Үүсгэсний дараа өөрчлөгдөхгүй — машинуудын утга хүчинтэй хэвээр байна',
    staleHint: 'Энэ утгатай машинууд утгаа хадгална, засахад дахин сонгоно.',
  },
  driver: {
    api: driverFields,
    canEdit: () =>
      loadDriverAccess().then(
        (a) => a.manage,
        () => false,
      ),
    title: 'Жолоочийн нэмэлт талбар',
    intro:
      'Жолоочийн өөрийн мэдээлэл: ажилд орсон огноо, цусны бүлэг, яаралтай үед холбогдох хүн гэх мэт. Жолооч бүртгэх маягтад гарч, жолоочийг сонгоход харагдана.',
    columns: 0,
    example: 'Яаралтай үед холбогдох хүн',
    emptyHint: '«Талбар нэмэх» товчоор жишээ нь «Ажилд орсон огноо» талбар үүсгэнэ үү.',
    readOnlyHint: 'Байгууллагын эзэн, паркийн менежер эсвэл диспетчер талбар нэмж болно.',
    deleteHint: 'Бүх жолоочоос энэ талбарын утга хамт устна. Буцаах боломжгүй.',
    keyHint: 'API-д хэрэглэнэ. Нэрээс автоматаар',
    typeHint: 'Үүсгэсний дараа өөрчлөгдөхгүй: жолооч нарын утга хүчинтэй хэвээр байна',
    staleHint: 'Энэ утгатай жолооч нар утгаа хадгална, засахад дахин сонгоно.',
  },
  place: {
    api: placeFields,
    canEdit: () => canEditGeofences(),
    title: 'Цэгийн нэмэлт талбар',
    intro:
      'Харилцагч, агуулах зэрэг цэгийн өөрийн мэдээлэл — хариуцсан ажилтан, гэрээний дугаар, ажиллах цаг гэх мэт. Цэг нэмэх маягтад гарч, цэгийг сонгоход харагдана.',
    columns: 0,
    example: 'Хариуцсан ажилтан',
    emptyHint: '«Талбар нэмэх» товчоор жишээ нь «Хариуцсан ажилтан» эсвэл «Ажиллах цаг» талбар үүсгэнэ үү.',
    readOnlyHint: 'Байгууллагын эзэн, паркийн менежер эсвэл диспетчер талбар нэмж болно.',
    deleteHint: 'Бүх цэгээс энэ талбарын утга хамт устна. Буцаах боломжгүй.',
    keyHint: 'API-д хэрэглэнэ. Нэрээс автоматаар',
    typeHint: 'Үүсгэсний дараа өөрчлөгдөхгүй — цэгүүдийн утга хүчинтэй хэвээр байна',
    staleHint: 'Энэ утгатай цэгүүд утгаа хадгална, засахад дахин сонгоно.',
  },
} satisfies Record<string, Kind>;

export default function FieldsSettings({ kind: name }: { kind: keyof typeof KINDS }) {
  const kind: Kind = KINDS[name];
  const { api } = kind;
  const [defs, setDefs] = useState<FieldDef[]>([]);
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [canEdit, setCanEdit] = useState(false);
  const [editing, setEditing] = useState<Editing>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const handle = useCallback((err: unknown): string => {
    if (err instanceof TenantBlockedError) {
      setLoad({ state: 'blocked', block: err.block });
      return '';
    }
    if (err instanceof FieldsError) {
      if (err.status === 401) toLogin();
      return err.message;
    }
    return 'Алдаа гарлаа. Дахин оролдоно уу';
  }, []);

  const apply = useCallback((list: FieldDef[]) => {
    setDefs([...list].sort((a, b) => a.position - b.position || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)));
    setLoad({ state: 'ready' });
  }, []);
  const fail = useCallback(
    (err: unknown) => {
      const message = handle(err);
      setLoad((l) => (l.state === 'blocked' ? l : { state: 'error', message }));
    },
    [handle],
  );
  const refresh = useCallback(() => api.list().then(apply, fail), [api, apply, fail]);

  useEffect(() => {
    let cancelled = false;
    api.list().then(
      (list) => {
        if (!cancelled) apply(list);
      },
      (err: unknown) => {
        if (!cancelled) fail(err);
      },
    );
    void kind.canEdit().then((ok) => {
      if (!cancelled) setCanEdit(ok);
    });
    return () => {
      cancelled = true;
    };
  }, [api, kind, apply, fail]);

  const move = async (from: number, to: number) => {
    const keys = reorder(defs, from, to);
    if (!keys) return;
    setBusy(true);
    setNotice(null);
    try {
      apply(await api.saveOrder(keys));
    } catch (err) {
      setNotice(handle(err));
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    setEditing(null);
  };
  const saved = async (message: string) => {
    setEditing(null);
    setNotice(message);
    await refresh();
  };

  return (
    <section className="settings-main" aria-labelledby="uf-title">
      <header className="settings-main__head">
        <div>
          <h1 id="uf-title">{kind.title}</h1>
          <p className="nm-muted">{kind.intro}</p>
        </div>
        {canEdit && load.state === 'ready' && (
          <button
            type="button"
            className="nm-btn nm-btn--primary nm-btn--sm"
            disabled={defs.length >= MAX_FIELDS}
            title={defs.length >= MAX_FIELDS ? `Хамгийн ихдээ ${String(MAX_FIELDS)} талбар` : undefined}
            onClick={() => {
              setNotice(null);
              setEditing({ mode: 'new' });
            }}
          >
            Талбар нэмэх
          </button>
        )}
      </header>

      <p className="settings-main__notice" role="status" aria-live="polite">
        {notice}
      </p>

      {load.state === 'blocked' && <TenantBlockedNotice block={load.block} />}
      {load.state === 'loading' && <p className="nm-muted">Ачаалж байна…</p>}
      {load.state === 'error' && (
        <div className="nm-empty" role="alert">
          <p>{load.message}</p>
          <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" onClick={() => void refresh()}>
            Дахин оролдох
          </button>
        </div>
      )}
      {load.state === 'ready' && defs.length === 0 && (
        <div className="nm-empty">
          <p className="nm-strong">Нэмэлт талбар алга</p>
          <p className="nm-muted">{canEdit ? kind.emptyHint : kind.readOnlyHint}</p>
        </div>
      )}
      {load.state === 'ready' && defs.length > 0 && (
        <table className="nm-table uf-table" aria-busy={busy}>
          <thead>
            <tr>
              {canEdit && (
                <th className="uf-table__order">
                  <span className="nm-sr">Дараалал</span>
                </th>
              )}
              <th>Нэр</th>
              <th>Түлхүүр</th>
              <th>Төрөл</th>
              {kind.columns > 0 && <th>Жагсаалтад</th>}
              {canEdit && (
                <th className="is-num">
                  <span className="nm-sr">Үйлдэл</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {defs.map((d, i) => (
              <tr key={d.key}>
                {canEdit && (
                  <td className="uf-table__order">
                    <button
                      type="button"
                      className="nm-btn nm-btn--ghost nm-btn--icon nm-btn--sm"
                      aria-label={`«${d.label}»-г дээш`}
                      disabled={busy || i === 0}
                      onClick={() => void move(i, i - 1)}
                    >
                      <Chevron up />
                    </button>
                    <button
                      type="button"
                      className="nm-btn nm-btn--ghost nm-btn--icon nm-btn--sm"
                      aria-label={`«${d.label}»-г доош`}
                      disabled={busy || i === defs.length - 1}
                      onClick={() => void move(i, i + 1)}
                    >
                      <Chevron />
                    </button>
                  </td>
                )}
                <td className="nm-strong">{d.label}</td>
                <td>
                  <code className="uf-table__key">{d.key}</code>
                </td>
                <td>
                  <span className="nm-tag">
                    {FIELD_TYPE_LABEL[d.type]}
                    {d.type === 'select' && d.options ? ` · ${String(d.options.length)}` : ''}
                  </span>
                </td>
                {kind.columns > 0 && (
                  <td className={i < kind.columns ? undefined : 'nm-muted'}>{i < kind.columns ? 'Багана' : '—'}</td>
                )}
                {canEdit && (
                  <td className="is-num uf-table__actions">
                    <button
                      type="button"
                      className="nm-btn nm-btn--ghost nm-btn--sm"
                      onClick={() => {
                        setNotice(null);
                        setEditing({ mode: 'edit', def: d });
                      }}
                    >
                      Засах
                    </button>
                    <button
                      type="button"
                      className="nm-btn nm-btn--ghost nm-btn--sm uf-table__del"
                      onClick={() => {
                        setNotice(null);
                        setEditing({ mode: 'delete', def: d });
                      }}
                    >
                      Устгах
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {editing?.mode === 'delete' && (
        <DeleteDialog
          kind={kind}
          def={editing.def}
          onClose={close}
          onError={handle}
          onDone={() => void saved(`«${editing.def.label}» талбарыг устгалаа`)}
        />
      )}
      {(editing?.mode === 'new' || editing?.mode === 'edit') && (
        <FieldDialog
          kind={kind}
          def={editing.mode === 'edit' ? editing.def : null}
          taken={defs.map((d) => d.key)}
          nextPosition={Math.min(999, (defs.at(-1)?.position ?? 0) + 10)}
          onClose={close}
          onError={handle}
          onDone={(d) => void saved(editing.mode === 'new' ? `«${d.label}» талбар нэмэгдлээ` : 'Хадгаллаа')}
        />
      )}
    </section>
  );
}

function Chevron({ up = false }: { up?: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <path
        d={up ? 'M4 10l4-4 4 4' : 'M4 6l4 4 4-4'}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function DeleteDialog({
  kind,
  def,
  onClose,
  onDone,
  onError,
}: {
  kind: Kind;
  def: FieldDef;
  onClose: () => void;
  onDone: () => void;
  onError: (err: unknown) => string;
}) {
  const ref = useModal(onClose);
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <dialog ref={ref} className="nm-dialog uf-dialog" role="alertdialog" aria-labelledby={titleId}>
      <div className="nm-dialog__body">
        <h2 className="nm-dialog__title" id={titleId}>
          «{def.label}» талбарыг устгах уу?
        </h2>
        <p className="nm-muted">{kind.deleteHint}</p>
        {error && (
          <p className="uf-dialog__error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="nm-dialog__footer">
        <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose} autoFocus>
          Болих
        </button>
        <button
          type="button"
          className="nm-btn nm-btn--danger"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            kind.api.remove(def.key).then(onDone, (err: unknown) => {
              setError(onError(err));
              setBusy(false);
            });
          }}
        >
          {busy ? 'Устгаж байна…' : 'Устгах'}
        </button>
      </div>
    </dialog>
  );
}

function FieldDialog({
  kind,
  def,
  taken,
  nextPosition,
  onClose,
  onDone,
  onError,
}: {
  kind: Kind;
  def: FieldDef | null;
  taken: readonly string[];
  nextPosition: number;
  onClose: () => void;
  onDone: (d: FieldDef) => void;
  onError: (err: unknown) => string;
}) {
  const ref = useModal(onClose);
  const id = useId();
  const [label, setLabel] = useState(def?.label ?? '');
  const [key, setKey] = useState(def?.key ?? '');
  const [keyTouched, setKeyTouched] = useState(def !== null);
  const [type, setType] = useState<FieldDef['type']>(def?.type ?? 'text');
  const [optionsText, setOptionsText] = useState((def?.options ?? []).join('\n'));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const effectiveKey = keyTouched ? key : suggestKey(label, taken);
  const options = parseOptions(optionsText);
  const removed = def?.options?.filter((o) => !options.includes(o)) ?? [];

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    const name = label.trim();
    if (name === '') errs.label = 'Нэр оруулна уу';
    else if (name.length > 100) errs.label = '100 тэмдэгтээс ихгүй';
    if (def === null) {
      if (!KEY_RE.test(effectiveKey)) errs.key = 'Жижиг латин үсгээр эхэлж, a–z, 0–9, _ (≤ 40)';
      else if (taken.includes(effectiveKey)) errs.key = 'Ийм түлхүүртэй талбар байна';
    }
    if (type === 'select') {
      if (options.length === 0) errs.options = 'Дор хаяж нэг сонголт';
      else if (options.length > MAX_OPTIONS) errs.options = `Хамгийн ихдээ ${String(MAX_OPTIONS)} сонголт`;
      else if (options.some((o) => o.length > 100)) errs.options = 'Сонголт бүр 100 тэмдэгтээс ихгүй';
    }
    setErrors(errs);
    if (Object.keys(errs).length > 0) return;
    const patch =
      def === null
        ? null
        : {
            ...(name !== def.label ? { label: name } : {}),
            ...(def.type === 'select' && options.join('\n') !== (def.options ?? []).join('\n') ? { options } : {}),
          };
    // Засахад өөрчлөлтгүй бол хүсэлт явуулахгүй.
    if (patch !== null && Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    const req =
      def === null || patch === null
        ? kind.api.create({
            key: effectiveKey,
            label: name,
            type,
            options: type === 'select' ? options : null,
            position: nextPosition,
          })
        : kind.api.update(def.key, patch);
    req.then(onDone, (err: unknown) => {
      setError(onError(err));
      setBusy(false);
    });
  };

  const err = (k: string) => errors[k];
  return (
    <dialog ref={ref} className="nm-dialog uf-dialog" aria-labelledby={`${id}-t`}>
      <form onSubmit={submit} noValidate>
        <div className="nm-dialog__body">
          <h2 className="nm-dialog__title" id={`${id}-t`}>
            {def ? 'Талбар засах' : 'Нэмэлт талбар нэмэх'}
          </h2>
          <div className="uf-dialog__fields">
            <label className="nm-field">
              <span className="nm-field__label">Нэр</span>
              <input
                className="nm-input"
                value={label}
                maxLength={120}
                autoFocus
                placeholder={`Жишээ нь: ${kind.example}`}
                aria-invalid={err('label') ? true : undefined}
                aria-describedby={err('label') ? `${id}-le` : undefined}
                onChange={(e) => {
                  setLabel(e.target.value);
                }}
              />
              {err('label') && (
                <span className="nm-field__error" id={`${id}-le`}>
                  {err('label')}
                </span>
              )}
            </label>
            <label className="nm-field">
              <span className="nm-field__label">Түлхүүр</span>
              <input
                className="nm-input nm-num"
                value={effectiveKey}
                maxLength={40}
                disabled={def !== null}
                spellCheck={false}
                aria-invalid={err('key') ? true : undefined}
                aria-describedby={`${id}-kh`}
                onChange={(e) => {
                  setKeyTouched(true);
                  setKey(e.target.value.toLowerCase());
                }}
              />
              <span className={err('key') ? 'nm-field__error' : 'nm-field__hint'} id={`${id}-kh`}>
                {err('key') ?? (def ? 'Үүсгэсний дараа өөрчлөгдөхгүй' : kind.keyHint)}
              </span>
            </label>
            <label className="nm-field">
              <span className="nm-field__label">Төрөл</span>
              <select
                className="nm-select"
                value={type}
                disabled={def !== null}
                aria-describedby={def ? `${id}-th` : undefined}
                onChange={(e) => {
                  setType(e.target.value as FieldDef['type']);
                }}
              >
                {TYPES.map((t) => (
                  <option key={t} value={t}>
                    {FIELD_TYPE_LABEL[t]}
                  </option>
                ))}
              </select>
              {def && (
                <span className="nm-field__hint" id={`${id}-th`}>
                  {kind.typeHint}
                </span>
              )}
            </label>
            {type === 'select' && (
              <label className="nm-field">
                <span className="nm-field__label">Сонголтууд · мөр бүрд нэг</span>
                <textarea
                  className="nm-input uf-dialog__options"
                  rows={5}
                  value={optionsText}
                  aria-invalid={err('options') ? true : undefined}
                  aria-describedby={`${id}-oh`}
                  onChange={(e) => {
                    setOptionsText(e.target.value);
                  }}
                />
                <span className={err('options') ? 'nm-field__error' : 'nm-field__hint'} id={`${id}-oh`}>
                  {err('options') ??
                    (removed.length > 0
                      ? `Хасагдах: ${removed.join(', ')}. ${kind.staleHint}`
                      : `${String(options.length)} сонголт`)}
                </span>
              </label>
            )}
          </div>
          {error && (
            <p className="uf-dialog__error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="nm-dialog__footer">
          <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
            Болих
          </button>
          <button type="submit" className="nm-btn nm-btn--primary" disabled={busy}>
            {busy ? 'Хадгалж байна…' : def ? 'Хадгалах' : 'Нэмэх'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
