'use client';
// Баримт нэмэх, сунгах, засах цонх. Хавсралт нь хадгалах үед илгээгдэнэ: «Болих» дарвал юу ч өөрчлөгдөхгүй.
import { t } from '@/i18n/t';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { GeofencesError } from '@/geofences/geofence-api';
import { Dialog } from '@/ui/dialogs';
import { Field } from '@/ui/fields';
import {
  ACCEPT,
  addFile,
  createDocument,
  deleteFile,
  DOCUMENT_KIND,
  documentName,
  EMPTY,
  type Errors,
  fileSize,
  fromDocument,
  KINDS,
  type Kind,
  MAX_FILES,
  prepareFile,
  renewalOf,
  toPayload,
  type UnitDocument,
  updateDocument,
  type Values,
} from './documents-api';
import { type BriefUnit, listBriefUnits, matchUnits } from './groups-api';

export type Editing =
  | { what: 'add'; unit: { id: string; name: string } | null }
  | { what: 'renew'; doc: UnitDocument }
  | { what: 'edit'; doc: UnitDocument };

const TITLE_HINT: Partial<Record<Kind, string>> = {
  permit: t('Жишээ нь: Хот хооронд, Аюултай ачаа'),
  insurance: t('Хэд хэдэн даатгалтай бол ялгах нэр'),
};
const SHOWN = 100;

export default function DocumentDialog({
  editing,
  onSaved,
  onClose,
  onDelete,
  onError,
}: {
  editing: Editing;
  onSaved: () => void;
  /** `changed` — цонх хаагдахаас өмнө зарим нь хадгалагдсан. */
  onClose: (changed: boolean) => void;
  /** Баталгаажуулах цонхыг дуудагч нээнэ. */
  onDelete: (d: UnitDocument) => void;
  onError: (err: unknown) => string;
}) {
  const formId = useId();
  const [unit, setUnit] = useState(editing.what === 'add' ? editing.unit : editing.doc.unit);
  // Баримт хадгалагдаад файл нь бүтэлгүйтвэл дахин хадгалахад давхар үүсгэхгүй.
  const [saved, setSaved] = useState<UnitDocument | null>(editing.what === 'edit' ? editing.doc : null);
  const [v, setV] = useState<Values>(
    editing.what === 'add' ? EMPTY : editing.what === 'renew' ? renewalOf(editing.doc) : fromDocument(editing.doc),
  );
  const [errors, setErrors] = useState<Errors>({});
  const [kept, setKept] = useState(editing.what === 'edit' ? editing.doc.files : []);
  const [dropped, setDropped] = useState<string[]>([]);
  const [staged, setStaged] = useState<File[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // Хуучныг солих нөхцөл нь төрөл, нэр ижил байх: сунгахад өөрчлүүлэхгүй.
  const renewing = editing.what === 'renew';
  const room = MAX_FILES - kept.length - staged.length;

  const set = <K extends keyof Values>(k: K, value: Values[K]): void => {
    setV((prev) => ({ ...prev, [k]: value }));
    setErrors((prev) => ({ ...prev, [k]: undefined }));
  };
  const submit = async (): Promise<void> => {
    if (busy !== null || !unit) return;
    const p = toPayload(v, editing.what === 'renew' ? editing.doc.expires_on : null);
    if (!p.ok) {
      setErrors(p.errors);
      return;
    }
    setBusy(t('Хадгалж байна…'));
    setError(null);
    try {
      const doc = saved ? await updateDocument(saved.id, p.body) : await createDocument(unit.id, p.body);
      setSaved(doc);
      setTouched(true);
      for (const f of dropped) {
        await deleteFile(doc.id, f).catch((err: unknown) => {
          // Өөр хүн аль хэдийн устгасан бол зорилго биелсэн.
          if (!(err instanceof GeofencesError && err.status === 404)) throw err;
        });
        setDropped((d) => d.filter((x) => x !== f));
      }
      for (const [i, f] of staged.entries()) {
        setBusy(staged.length > 1 ? t('Файл {0}/{1}…', String(i + 1), String(staged.length)) : t('Файл илгээж байна…'));
        const made = await addFile(doc.id, await prepareFile(f));
        setKept((k) => [...k, made]);
        setStaged((s) => s.filter((x) => x !== f));
      }
      onSaved();
    } catch (err) {
      setError(onError(err));
      setBusy(null);
    }
  };
  const title =
    editing.what === 'edit'
      ? documentName(editing.doc)
      : editing.what === 'renew'
        ? t('{0}: сунгах', documentName(editing.doc))
        : t('Баримт нэмэх');
  const text = (k: 'number' | 'issuer' | 'title', label: string, max: number, hint?: string) => (
    <Field label={label} error={errors[k]} hint={hint}>
      {(id, bad) => (
        <input
          id={id}
          className="nm-input"
          value={v[k]}
          maxLength={max}
          disabled={k === 'title' && renewing}
          aria-invalid={bad}
          onChange={(e) => {
            set(k, e.target.value);
          }}
        />
      )}
    </Field>
  );
  const date = (k: 'issued_on' | 'expires_on', label: string, hint?: string) => (
    <Field label={label} error={errors[k]} hint={hint}>
      {(id, bad) => (
        <input
          id={id}
          type="date"
          className="nm-input nm-num"
          min="1950-01-01"
          max="2199-12-31"
          value={v[k]}
          aria-invalid={bad}
          onChange={(e) => {
            set(k, e.target.value);
          }}
        />
      )}
    </Field>
  );

  // Машины маягтын дотор нээгддэг: <form> доторх <form> болохгүйн тулд body-д гаргана.
  return createPortal(
    <Dialog
      title={title}
      onClose={() => {
        onClose(touched);
      }}
    >
      <form
        id={formId}
        className="nm-dialog__body uf-dialog__fields"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          // React-ийн үйл явдал portal-аас гадна маягт руу дамждаг.
          e.stopPropagation();
          void submit();
        }}
      >
        {editing.what === 'add' && editing.unit === null ? (
          <UnitPick picked={unit?.id ?? null} locked={saved !== null} onPick={setUnit} onError={onError} />
        ) : (
          <p className="nm-muted docs-dialog__unit">
            {unit?.name}
            {editing.what === 'renew' && editing.doc.expires_on
              ? t(' · одоогийн хугацаа: {0}', editing.doc.expires_on)
              : ''}
          </p>
        )}
        <Field label={t('Төрөл')}>
          {(id) => (
            <select
              id={id}
              className="nm-select"
              value={v.kind}
              disabled={renewing}
              onChange={(e) => {
                set('kind', KINDS.find((k) => k === e.target.value) ?? 'other');
              }}
            >
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {DOCUMENT_KIND[k]}
                </option>
              ))}
            </select>
          )}
        </Field>
        {((!renewing && (v.kind === 'permit' || v.kind === 'insurance' || v.kind === 'other')) || v.title !== '') &&
          text('title', t('Баримтын нэр'), 100, TITLE_HINT[v.kind])}
        <div className="docs-dialog__pair">
          {date('issued_on', t('Олгосон'))}
          {date('expires_on', t('Дуусах'), t('Хүчинтэй сүүлийн өдөр'))}
        </div>
        <div className="docs-dialog__pair">
          {text('number', t('Дугаар'), 100)}
          {text('issuer', t('Олгосон байгууллага'), 200)}
        </div>
        <Field label={t('Тэмдэглэл')}>
          {(id) => (
            <textarea
              id={id}
              className="nm-input docs-dialog__note"
              rows={2}
              maxLength={1000}
              value={v.note}
              onChange={(e) => {
                set('note', e.target.value);
              }}
            />
          )}
        </Field>
        <div className="nm-field">
          <span className="nm-field__label">
            {t('Файл')} <span className="nm-opt">{t('· PDF эсвэл зураг')}</span>
          </span>
          {(kept.length > 0 || staged.length > 0) && (
            <ul className="docs-files">
              {kept.map((f, i) => (
                <li key={f.id}>
                  <span>
                    {f.content_type === 'application/pdf' ? 'PDF' : t('Зураг')} {i + 1}
                  </span>
                  <span className="nm-muted nm-num">{fileSize(f.size_bytes)}</span>
                  <button
                    type="button"
                    className="nm-btn nm-btn--ghost nm-btn--sm"
                    disabled={busy !== null}
                    aria-label={t('Хавсралт {0}-г хасах', String(i + 1))}
                    onClick={() => {
                      setKept(kept.filter((x) => x !== f));
                      setDropped([...dropped, f.id]);
                    }}
                  >
                    {t('Хасах')}
                  </button>
                </li>
              ))}
              {staged.map((f) => (
                <li key={`${f.name}-${String(f.lastModified)}-${String(f.size)}`}>
                  <span title={f.name}>{f.name}</span>
                  <span className="nm-muted">{t('шинэ')}</span>
                  <button
                    type="button"
                    className="nm-btn nm-btn--ghost nm-btn--sm"
                    disabled={busy !== null}
                    aria-label={t('{0}: хасах', f.name)}
                    onClick={() => {
                      setStaged(staged.filter((x) => x !== f));
                    }}
                  >
                    {t('Хасах')}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <input
            ref={input}
            type="file"
            accept={ACCEPT}
            multiple
            hidden
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = '';
              const same = (a: File, b: File) =>
                a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;
              const fresh = files.filter((f) => !staged.some((s) => same(s, f)));
              setStaged([...staged, ...fresh.slice(0, room)]);
              setError(fresh.length > room ? t('Нэг баримтад {0} хүртэл файл хавсаргана', String(MAX_FILES)) : null);
            }}
          />
          {room > 0 && (
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm docs-dialog__attach"
              disabled={busy !== null}
              onClick={() => input.current?.click()}
            >
              {t('Файл сонгох')}
            </button>
          )}
        </div>
        {error && (
          <p className="nm-field__error" role="alert">
            {error}
            {touched && t(' Баримт өөрөө хадгалагдсан, файлыг дахин оролдоно уу.')}
          </p>
        )}
      </form>
      <div className="nm-dialog__footer">
        {editing.what === 'edit' && (
          <button
            type="button"
            className="nm-btn nm-btn--ghost uf-table__del docs-dialog__del"
            disabled={busy !== null}
            onClick={() => {
              onDelete(editing.doc);
            }}
          >
            {t('Устгах')}
          </button>
        )}
        <button
          type="button"
          className="nm-btn nm-btn--secondary"
          disabled={busy !== null}
          onClick={() => {
            onClose(touched);
          }}
        >
          {t('Болих')}
        </button>
        <button type="submit" form={formId} className="nm-btn nm-btn--primary" disabled={busy !== null || !unit}>
          {busy ?? (editing.what === 'edit' ? t('Хадгалах') : t('Нэмэх'))}
        </button>
      </div>
    </Dialog>,
    document.body,
  );
}

function UnitPick({
  picked,
  locked,
  onPick,
  onError,
}: {
  picked: string | null;
  locked: boolean;
  onPick: (u: BriefUnit) => void;
  onError: (err: unknown) => string;
}) {
  const id = useId();
  const [units, setUnits] = useState<BriefUnit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  useEffect(() => {
    let cancelled = false;
    listBriefUnits().then(
      (u) => {
        if (!cancelled) setUnits(u);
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
  return (
    <div className="nm-field">
      <label className="nm-field__label" htmlFor={`${id}-q`}>
        {t('Машин')}
      </label>
      {error ? (
        <span className="nm-field__error" role="alert">
          {error}
        </span>
      ) : units === null ? (
        <span className="nm-muted">{t('Ачаалж байна…')}</span>
      ) : (
        <div className="ar-pick__box drv-pick docs-dialog__pick">
          <input
            id={`${id}-q`}
            type="search"
            className="nm-input"
            placeholder={t('Нэр, улсын дугаар')}
            autoFocus
            disabled={locked}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
            }}
          />
          <ul role="radiogroup" aria-label={t('Машин')}>
            {rows.slice(0, SHOWN).map((u) => (
              <li key={u.id}>
                <label>
                  <input
                    type="radio"
                    className="nm-check"
                    name={`${id}-unit`}
                    checked={picked === u.id}
                    disabled={locked}
                    onChange={() => {
                      onPick(u);
                    }}
                  />
                  <span>{u.name}</span>
                  <span className="nm-muted">{u.plate_number === u.name ? '' : u.plate_number}</span>
                </label>
              </li>
            ))}
          </ul>
          {rows.length === 0 && <p className="nm-muted ar-pick__more">{t('Машин олдсонгүй')}</p>}
          {rows.length > SHOWN && (
            <p className="nm-muted ar-pick__more">{t('Дахиад {0} байна, хайж нарийсгана уу', rows.length - SHOWN)}</p>
          )}
        </div>
      )}
    </div>
  );
}
