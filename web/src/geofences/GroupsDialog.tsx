'use client';
// Геозоны бүлгүүдийг удирдах цонх: жагсаалт → үүсгэх/засах (нэр, геозонууд) → устгах.
import { type SyntheticEvent, useId, useState } from 'react';
import { useModal } from '@/ui/use-modal';
import { DEFAULT_COLOR, type Geofence, GeofencesError, matchGeofences } from './geofence-api';
import { deleteGeofenceGroup, type GeofenceGroup, groupCounts, saveGeofenceGroup } from './geofence-groups-api';

type View = { type: 'list' } | { type: 'edit'; group: GeofenceGroup | null } | { type: 'delete'; group: GeofenceGroup };

/** Нэг дор зурах мөр; үлдсэнийг хайлтаар. */
const VISIBLE = 200;

export default function GroupsDialog({
  groups,
  geofences,
  onError,
  onChanged,
  onClose,
}: {
  groups: readonly GeofenceGroup[];
  geofences: readonly Geofence[];
  onError: (err: unknown) => string;
  /** Бүлэг, гишүүнчлэлийг дахин татна. */
  onChanged: () => Promise<void>;
  /** Тогтвортой функц байна (useModal). */
  onClose: () => void;
}) {
  const ref = useModal(onClose);
  const id = useId();
  // Бүлэг байхгүй бол шууд үүсгэх маягт.
  const [view, setView] = useState<View>(groups.length === 0 ? { type: 'edit', group: null } : { type: 'list' });
  const [notice, setNotice] = useState<string | null>(null);
  const counts = groupCounts(geofences);
  const back = (text: string | null): void => {
    setNotice(text);
    setView({ type: 'list' });
  };

  return (
    <dialog ref={ref} className="nm-dialog uf-dialog" aria-labelledby={`${id}-t`}>
      {view.type === 'edit' ? (
        <EditGroup
          key={view.group?.id ?? 'new'}
          titleId={`${id}-t`}
          group={view.group}
          geofences={geofences}
          onError={onError}
          onCancel={() => {
            if (groups.length === 0) onClose();
            else back(null);
          }}
          onSaved={async (text) => {
            await onChanged();
            back(text);
          }}
        />
      ) : view.type === 'delete' ? (
        <DeleteGroup
          titleId={`${id}-t`}
          group={view.group}
          count={counts.get(view.group.id) ?? 0}
          onError={onError}
          onCancel={() => {
            back(null);
          }}
          onDeleted={async () => {
            await onChanged();
            back(`«${view.group.name}» устгагдлаа`);
          }}
        />
      ) : (
        <>
          <div className="nm-dialog__body">
            <h2 className="nm-dialog__title" id={`${id}-t`}>
              Геозоны бүлгүүд
            </h2>
            <p className="geo-groups__notice" role="status">
              {notice}
            </p>
            {groups.length === 0 ? (
              <p className="nm-muted">Бүлэг алга.</p>
            ) : (
              <ul className="geo-groups">
                {groups.map((g) => (
                  <li key={g.id}>
                    <span className="geo__name">{g.name}</span>
                    <span className="nm-muted nm-num">{counts.get(g.id) ?? 0} геозон</span>
                    <button
                      type="button"
                      className="nm-btn nm-btn--ghost nm-btn--sm"
                      aria-label={`«${g.name}» засах`}
                      onClick={() => {
                        setView({ type: 'edit', group: g });
                      }}
                    >
                      Засах
                    </button>
                    <button
                      type="button"
                      className="nm-btn nm-btn--ghost nm-btn--sm geo__del"
                      aria-label={`«${g.name}» устгах`}
                      onClick={() => {
                        setView({ type: 'delete', group: g });
                      }}
                    >
                      Устгах
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="nm-dialog__footer">
            <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
              Хаах
            </button>
            <button
              type="button"
              className="nm-btn nm-btn--primary"
              onClick={() => {
                setView({ type: 'edit', group: null });
              }}
            >
              Шинэ бүлэг
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}

function EditGroup({
  titleId,
  group,
  geofences,
  onError,
  onCancel,
  onSaved,
}: {
  titleId: string;
  group: GeofenceGroup | null;
  geofences: readonly Geofence[];
  onError: (err: unknown) => string;
  onCancel: () => void;
  onSaved: (notice: string) => Promise<void>;
}) {
  const id = useId();
  const [before] = useState(
    () => new Set(group ? geofences.filter((g) => g.groups?.includes(group.id)).map((g) => g.id) : []),
  );
  const [picked, setPicked] = useState<ReadonlySet<string>>(before);
  // Гишүүд дээрээ: нээх үеийн байдлаар, сонгох бүрд мөр үсрэхгүй.
  const [sorted] = useState(() => {
    const all = matchGeofences(geofences, '');
    return [...all.filter((g) => before.has(g.id)), ...all.filter((g) => !before.has(g.id))];
  });
  const [name, setName] = useState(group?.name ?? '');
  const [query, setQuery] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const match = new Set(matchGeofences(sorted, query).map((g) => g.id));
  const found = sorted.filter((g) => match.has(g.id));
  const pickedFound = found.filter((g) => picked.has(g.id)).length;

  const submit = async (e: SyntheticEvent): Promise<void> => {
    e.preventDefault();
    const n = name.trim();
    if (n === '') {
      setNameError('Нэр оруулна уу');
      return;
    }
    const add = [...picked].filter((x) => !before.has(x));
    const remove = [...before].filter((x) => !picked.has(x));
    if (group && n === group.name && add.length === 0 && remove.length === 0) {
      onCancel();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await saveGeofenceGroup(group?.id ?? null, { name: n, add, remove });
      await onSaved(group ? `«${n}» хадгалагдлаа` : `«${n}» нэмэгдлээ`);
    } catch (err) {
      if (err instanceof GeofencesError && err.status === 409) setNameError(err.message);
      else setError(onError(err));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} noValidate>
      <div className="nm-dialog__body">
        <h2 className="nm-dialog__title" id={titleId}>
          {group ? 'Бүлэг засах' : 'Шинэ бүлэг'}
        </h2>
        <div className="uf-dialog__fields">
          <div className="nm-field">
            <label className="nm-field__label" htmlFor={`${id}-n`}>
              Нэр
            </label>
            <input
              id={`${id}-n`}
              className="nm-input"
              maxLength={200}
              autoFocus
              placeholder="Агуулах, Уурхай, Хориотой бүс…"
              value={name}
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? `${id}-ne` : undefined}
              onChange={(e) => {
                setName(e.target.value);
                setNameError(null);
              }}
            />
            {nameError && (
              <span className="nm-field__error" id={`${id}-ne`} role="alert">
                {nameError}
              </span>
            )}
          </div>
          {geofences.length > 0 && (
            <div className="nm-field">
              <label className="nm-field__label" htmlFor={`${id}-q`}>
                Геозонууд <span className="nm-opt nm-num">· {picked.size} сонгосон</span>
              </label>
              <input
                id={`${id}-q`}
                type="search"
                className="nm-input"
                placeholder="Нэр, кодоор хайх"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                }}
                onKeyDown={(e) => {
                  // Хайлтын Enter маягтыг илгээхгүй.
                  if (e.key === 'Enter') e.preventDefault();
                }}
              />
              {found.length === 0 ? (
                <p className="nm-muted">«{query.trim()}» олдсонгүй</p>
              ) : (
                <div className="geo-groups__pick">
                  <label className="geo-import__all">
                    <input
                      type="checkbox"
                      checked={pickedFound === found.length}
                      ref={(el) => {
                        if (el) el.indeterminate = pickedFound > 0 && pickedFound < found.length;
                      }}
                      onChange={(e) => {
                        const next = new Set(picked);
                        for (const g of found) {
                          if (e.target.checked) next.add(g.id);
                          else next.delete(g.id);
                        }
                        setPicked(next);
                      }}
                    />
                    <span className="nm-strong nm-num">
                      {query.trim() ? 'Олдсон бүгд' : 'Бүгд'} ({found.length})
                    </span>
                  </label>
                  <ul className="geo-import__rows">
                    {found.slice(0, VISIBLE).map((g) => (
                      <li key={g.id}>
                        <label>
                          <input
                            type="checkbox"
                            checked={picked.has(g.id)}
                            onChange={(e) => {
                              const next = new Set(picked);
                              if (e.target.checked) next.add(g.id);
                              else next.delete(g.id);
                              setPicked(next);
                            }}
                          />
                          <span
                            className="geo__dot"
                            style={{ background: g.color ?? DEFAULT_COLOR }}
                            aria-hidden="true"
                          />
                          <span className="geo__name">{g.name}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                  {found.length > VISIBLE && (
                    <p className="nm-field__hint">Эхний {VISIBLE} харагдаж байна. Хайлтаар нарийсгана уу.</p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
        {error && (
          <p className="uf-dialog__error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="nm-dialog__footer">
        <button type="button" className="nm-btn nm-btn--secondary" onClick={onCancel} disabled={busy}>
          Болих
        </button>
        <button type="submit" className="nm-btn nm-btn--primary" disabled={busy}>
          {busy ? 'Хадгалж байна…' : 'Хадгалах'}
        </button>
      </div>
    </form>
  );
}

function DeleteGroup({
  titleId,
  group,
  count,
  onError,
  onCancel,
  onDeleted,
}: {
  titleId: string;
  group: GeofenceGroup;
  count: number;
  onError: (err: unknown) => string;
  onCancel: () => void;
  onDeleted: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (): Promise<void> => {
    setBusy(true);
    try {
      await deleteGeofenceGroup(group.id).catch((err: unknown) => {
        // Өөр хэрэглэгч аль хэдийн устгасан — үр дүн ижил.
        if (!(err instanceof GeofencesError && err.status === 404)) throw err;
      });
      await onDeleted();
    } catch (err) {
      setError(onError(err));
      setBusy(false);
    }
  };
  return (
    <>
      <div className="nm-dialog__body">
        <h2 className="nm-dialog__title" id={titleId}>
          «{group.name}» бүлгийг устгах уу?
        </h2>
        <p className="nm-muted">
          {count > 0 ? `Доторх ${String(count)} геозон устахгүй, зөвхөн бүлгээс гарна.` : 'Бүлэг хоосон байна.'}
        </p>
        {error && (
          <p className="uf-dialog__error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="nm-dialog__footer">
        <button type="button" className="nm-btn nm-btn--secondary" onClick={onCancel} autoFocus>
          Болих
        </button>
        <button type="button" className="nm-btn nm-btn--danger" disabled={busy} onClick={() => void run()}>
          {busy ? 'Устгаж байна…' : 'Устгах'}
        </button>
      </div>
    </>
  );
}
