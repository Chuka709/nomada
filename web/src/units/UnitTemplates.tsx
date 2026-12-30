'use client';
// Тохиргоо → Тохиргооны загвар (M08): жагсаалт, нэр солих, устгах. Үүсгэх нь машины «Тохиргоо хуулах» хуудаснаас.
import { t as tr } from '@/i18n/t';
import Link from 'next/link';
import { type SyntheticEvent, useEffect, useId, useState } from 'react';
import { GeofencesError } from '@/geofences/geofence-api';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { useModal } from '@/ui/use-modal';
import { ListState } from '@/users/ListState';
import { contentOptions, deleteTemplate, listTemplates, renameTemplate, type UnitTemplate } from './templates-api';
import { type FieldDef, loadFieldDefs } from './units-list';

type Editing = { mode: 'rename' | 'delete'; template: UnitTemplate } | null;

export default function UnitTemplates() {
  const { block, handle } = useSettingsErrors();
  const [data, setData] = useState<{ list: UnitTemplate[]; defs: FieldDef[] } | null>(null);
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const [round, setRound] = useState(0);
  const [editing, setEditing] = useState<Editing>(null);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let cancelled = false;
    Promise.all([listTemplates(), loadFieldDefs()]).then(
      ([list, defs]) => {
        if (cancelled) return;
        setData({ list, defs });
        setFailed(null);
      },
      (err: unknown) => {
        if (!cancelled)
          setFailed({ text: handle(err), forbidden: err instanceof GeofencesError && err.status === 403 });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [round, handle]);
  const reload = () => {
    setRound((n) => n + 1);
  };
  const close = () => {
    setEditing(null);
  };
  const saved = (text: string) => {
    close();
    setNotice(text);
    reload();
  };
  const ready = !block && !failed && data !== null;

  return (
    <section className="settings-main" aria-labelledby="ut-title">
      <header className="settings-main__head">
        <div>
          <h1 id="ut-title">{tr('Тохиргооны загвар')}</h1>
          <p className="nm-muted">
            {tr(
              'Ижил төрлийн машинуудын тохиргоог нэг дор хадгалж, шинэ машинд хэрэглэнэ. Загвараа шинэчилбэл хуучин хувилбартай үлдсэн машинуудад тараана.',
            )}
          </p>
        </div>
      </header>
      <p className="settings-main__notice" role="status" aria-live="polite">
        {notice}
      </p>
      {!ready && (
        <ListState
          block={block}
          loading={data === null}
          failed={failed}
          forbidden={tr('Загвар ашиглахад машин тохируулах эрх хэрэгтэй')}
          retry={reload}
        />
      )}
      {ready && data.list.length === 0 && (
        <div className="nm-empty">
          <p className="nm-strong">{tr('Загвар алга')}</p>
          <p className="nm-muted">
            {tr('Зөв тохируулсан машинаа нээгээд «Тохиргоо хуулах» хуудсанд «Загвар болгож хадгалах» дарна уу.')}
          </p>
          <Link href="/units" className="nm-btn nm-btn--secondary nm-btn--sm">
            {tr('Машин сонгох')}
          </Link>
        </div>
      )}
      {ready && data.list.length > 0 && (
        <ul className="ut-list">
          {data.list.map((t) => (
            <Row key={t.id} t={t} defs={data.defs} onEdit={setEditing} />
          ))}
        </ul>
      )}
      {editing?.mode === 'rename' && (
        <RenameDialog
          t={editing.template}
          onClose={close}
          onError={handle}
          onDone={() => {
            saved(tr('Нэрийг хадгаллаа'));
          }}
        />
      )}
      {editing?.mode === 'delete' && (
        <DeleteDialog
          t={editing.template}
          onClose={close}
          onError={handle}
          onDone={() => {
            saved(tr('«{0}» загварыг устгалаа', editing.template.name));
          }}
        />
      )}
    </section>
  );
}

function Row({ t, defs, onEdit }: { t: UnitTemplate; defs: readonly FieldDef[]; onEdit: (e: Editing) => void }) {
  const href = `/settings/unit-templates/${t.id}`;
  return (
    <li>
      <div className="ut-list__main">
        <h2>
          <Link href={href}>{t.name}</Link>
        </h2>
        <p className="ut-list__content">
          {contentOptions(t.content, defs)
            .map((o) => (o.key.startsWith('sensors.') ? o.label : `${o.label}: ${o.value ?? ''}`))
            .join(' · ')}
        </p>
        <p className="nm-muted">
          {t.units_total === 0 ? tr('Хэрэглэсэн машин алга') : tr('{0} машинд хэрэглэсэн', String(t.units_total))}
          {t.units_outdated > 0 && (
            <span className="ut-list__old">{tr(', {0} нь хуучин хувилбартай', t.units_outdated)}</span>
          )}
        </p>
      </div>
      <div className="nt-actions">
        <Link
          href={href}
          className={`nm-btn nm-btn--sm ${t.units_outdated > 0 ? 'nm-btn--primary' : 'nm-btn--secondary'}`}
        >
          {t.units_outdated > 0 ? tr('{0} машинд тараах', String(t.units_outdated)) : tr('Хэрэглэх')}
        </Link>
        <button
          type="button"
          className="nm-btn nm-btn--ghost nm-btn--sm"
          aria-label={tr('«{0}» загварын нэр солих', t.name)}
          onClick={() => {
            onEdit({ mode: 'rename', template: t });
          }}
        >
          {tr('Нэр солих')}
        </button>
        <button
          type="button"
          className="nm-btn nm-btn--ghost nm-btn--sm uf-table__del"
          aria-label={tr('«{0}» загварыг устгах', t.name)}
          onClick={() => {
            onEdit({ mode: 'delete', template: t });
          }}
        >
          {tr('Устгах')}
        </button>
      </div>
    </li>
  );
}

interface DialogProps {
  t: UnitTemplate;
  onClose: () => void;
  onDone: () => void;
  onError: (err: unknown) => string;
}
function RenameDialog({ t, onClose, onDone, onError }: DialogProps) {
  const ref = useModal(onClose);
  const id = useId();
  const [name, setName] = useState(t.name);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (n === '') {
      setError(tr('Загварын нэр оруулна уу'));
      return;
    }
    if (n === t.name) {
      onClose();
      return;
    }
    setBusy(true);
    setError('');
    renameTemplate(t, n).then(onDone, (err: unknown) => {
      setError(onError(err));
      setBusy(false);
    });
  };
  return (
    <dialog ref={ref} className="nm-dialog uf-dialog" aria-labelledby={id}>
      <form onSubmit={submit} noValidate>
        <div className="nm-dialog__body">
          <h2 className="nm-dialog__title" id={id}>
            {tr('Нэр солих')}
          </h2>
          <label className="nm-field">
            <span className="nm-field__label">{tr('Нэр')}</span>
            <input
              className="nm-input"
              value={name}
              maxLength={100}
              autoFocus
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          </label>
          {error !== '' && (
            <p className="uf-dialog__error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="nm-dialog__footer">
          <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
            {tr('Болих')}
          </button>
          <button type="submit" className="nm-btn nm-btn--primary" disabled={busy}>
            {busy ? tr('Хадгалж байна…') : tr('Хадгалах')}
          </button>
        </div>
      </form>
    </dialog>
  );
}

function DeleteDialog({ t, onClose, onDone, onError }: DialogProps) {
  const ref = useModal(onClose);
  const id = useId();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <dialog ref={ref} className="nm-dialog uf-dialog" role="alertdialog" aria-labelledby={id}>
      <div className="nm-dialog__body">
        <h2 className="nm-dialog__title" id={id}>
          {tr('«{0}» загварыг устгах уу?', t.name)}
        </h2>
        <p className="nm-muted">{tr('Хэрэглэсэн машинуудын тохиргоо хэвээр үлдэнэ. Загварыг буцаах боломжгүй.')}</p>
        {error !== '' && (
          <p className="uf-dialog__error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="nm-dialog__footer">
        <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose} autoFocus>
          {tr('Болих')}
        </button>
        <button
          type="button"
          className="nm-btn nm-btn--danger"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            deleteTemplate(t.id).then(onDone, (err: unknown) => {
              setError(onError(err));
              setBusy(false);
            });
          }}
        >
          {busy ? tr('Устгаж байна…') : tr('Устгах')}
        </button>
      </div>
    </dialog>
  );
}
