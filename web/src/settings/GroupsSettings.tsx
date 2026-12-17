'use client';

// Тохиргоо → Машины бүлэг (M06). Мод хэлбэрийн жагсаалт: бүлэг, дэд бүлэг үүсгэх, нэр/код/дээд бүлэг засах,
// устгах. Засах эрхгүй (units.configure) хэрэглэгч зөвхөн харна. Бүлгээр хязгаарлагдсан хэрэглэгч үндсэн түвшинд
// бүлэг үүсгэхгүй (API ч мөрдүүлнэ).
import { type SyntheticEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { toLogin } from '@/shell/to-login';
import {
  type Access,
  buildTree,
  createGroup,
  deleteGroup,
  type Group,
  type GroupInput,
  GroupsError,
  listGroups,
  loadAccess,
  subtreeOf,
  updateGroup,
} from '@/units/groups-api';
import { type TenantBlock, TenantBlockedError } from '@/units/load-states';

type Load =
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'blocked'; block: TenantBlock }
  | { state: 'ready' };
type Editing =
  | { mode: 'new'; parent: Group | null }
  | { mode: 'edit'; group: Group }
  | { mode: 'delete'; group: Group; children: number }
  | null;

export default function GroupsSettings() {
  const [groups, setGroups] = useState<Group[]>([]);
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [access, setAccess] = useState<Access>({ canEdit: false, unitAccess: 'groups' });
  const [editing, setEditing] = useState<Editing>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const tree = useMemo(() => buildTree(groups), [groups]);

  const handle = useCallback((err: unknown): string => {
    if (err instanceof TenantBlockedError) {
      setLoad({ state: 'blocked', block: err.block });
      return '';
    }
    if (err instanceof GroupsError) {
      if (err.status === 401) toLogin();
      return err.message;
    }
    return 'Алдаа гарлаа. Дахин оролдоно уу';
  }, []);
  const apply = useCallback((list: Group[]) => {
    setGroups(list);
    setLoad({ state: 'ready' });
  }, []);
  const fail = useCallback(
    (err: unknown) => {
      const message = handle(err);
      setLoad((l) => (l.state === 'blocked' ? l : { state: 'error', message }));
    },
    [handle],
  );
  const refresh = useCallback(() => listGroups().then(apply, fail), [apply, fail]);

  useEffect(() => {
    let cancelled = false;
    listGroups().then(
      (list) => {
        if (!cancelled) apply(list);
      },
      (err: unknown) => {
        if (!cancelled) fail(err);
      },
    );
    void loadAccess().then((a) => {
      if (!cancelled) setAccess(a);
    });
    return () => {
      cancelled = true;
    };
  }, [apply, fail]);

  const open = (e: Editing) => {
    setNotice(null);
    setEditing(e);
  };
  const close = useCallback(() => {
    setEditing(null);
  }, []);
  const saved = async (message: string) => {
    setEditing(null);
    setNotice(message);
    await refresh();
  };
  const canAddRoot = access.canEdit && access.unitAccess === 'all';

  return (
    <section className="settings-main" aria-labelledby="gr-title">
      <header className="settings-main__head">
        <div>
          <h1 id="gr-title">Машины бүлэг</h1>
          <p className="nm-muted">
            Машинуудыг салбар, төсөл, хариуцагчаар бүлэглэнэ. Хэрэглэгчийн эрхийг бүлгээр хязгаарлавал тэр хэрэглэгч
            бүлэг ба дэд бүлгүүдийн машиныг л харна.
          </p>
        </div>
        {canAddRoot && load.state === 'ready' && (
          <button
            type="button"
            className="nm-btn nm-btn--primary nm-btn--sm"
            onClick={() => {
              open({ mode: 'new', parent: null });
            }}
          >
            Бүлэг нэмэх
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
      {load.state === 'ready' && groups.length === 0 && (
        <div className="nm-empty">
          <p className="nm-strong">Бүлэг алга</p>
          <p className="nm-muted">
            {canAddRoot
              ? '«Бүлэг нэмэх» товчоор жишээ нь «Улаанбаатар» эсвэл «Уурхайн төсөл» бүлэг үүсгэнэ үү.'
              : 'Байгууллагын эзэн эсвэл паркийн менежер бүлэг үүсгэж болно.'}
          </p>
        </div>
      )}
      {load.state === 'ready' && groups.length > 0 && (
        <table className="nm-table gr-table">
          <thead>
            <tr>
              <th>Нэр</th>
              <th>Код</th>
              <th className="is-num">Машин</th>
              {access.canEdit && (
                <th className="is-num">
                  <span className="nm-sr">Үйлдэл</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {tree.map(({ group: g, depth, children }) => (
              <tr key={g.id}>
                <td>
                  <span className="gr-table__name" style={{ paddingInlineStart: `${String(depth * 20)}px` }}>
                    {depth > 0 && <span className="gr-table__branch" aria-hidden="true" />}
                    <span className="nm-strong">{g.name}</span>
                    {children > 0 && <span className="nm-muted gr-table__sub">· {children} дэд</span>}
                  </span>
                </td>
                <td className={g.external_id ? undefined : 'nm-muted'}>
                  {g.external_id ? <code className="uf-table__key">{g.external_id}</code> : '—'}
                </td>
                <td className="is-num nm-num">{g.unit_count}</td>
                {access.canEdit && (
                  <td className="is-num uf-table__actions">
                    <button
                      type="button"
                      className="nm-btn nm-btn--ghost nm-btn--sm"
                      onClick={() => {
                        open({ mode: 'new', parent: g });
                      }}
                    >
                      Дэд бүлэг
                    </button>
                    <button
                      type="button"
                      className="nm-btn nm-btn--ghost nm-btn--sm"
                      onClick={() => {
                        open({ mode: 'edit', group: g });
                      }}
                    >
                      Засах
                    </button>
                    <button
                      type="button"
                      className="nm-btn nm-btn--ghost nm-btn--sm uf-table__del"
                      onClick={() => {
                        open({ mode: 'delete', group: g, children });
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
          group={editing.group}
          subgroups={editing.children}
          onClose={close}
          onError={handle}
          onDone={() => void saved(`«${editing.group.name}» бүлгийг устгалаа`)}
        />
      )}
      {(editing?.mode === 'new' || editing?.mode === 'edit') && (
        <GroupDialog
          group={editing.mode === 'edit' ? editing.group : null}
          parent={editing.mode === 'new' ? editing.parent : null}
          groups={groups}
          allowRoot={access.unitAccess === 'all'}
          onClose={close}
          onError={handle}
          onDone={(g) => void saved(editing.mode === 'new' ? `«${g.name}» бүлэг нэмэгдлээ` : 'Хадгаллаа')}
        />
      )}
    </section>
  );
}

/** Native <dialog>: Esc, фокус барих, backdrop-ийг хөтөч хариуцна. */
function useModal(onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (!d.open) d.showModal();
    const cancel = (e: Event) => {
      e.preventDefault();
      onClose();
    };
    d.addEventListener('cancel', cancel);
    return () => {
      d.removeEventListener('cancel', cancel);
    };
  }, [onClose]);
  return ref;
}

function DeleteDialog({
  group,
  subgroups,
  onClose,
  onDone,
  onError,
}: {
  group: Group;
  subgroups: number;
  onClose: () => void;
  onDone: () => void;
  onError: (err: unknown) => string;
}) {
  const ref = useModal(onClose);
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const blocked = subgroups > 0;
  return (
    <dialog ref={ref} className="nm-dialog uf-dialog" role="alertdialog" aria-labelledby={titleId}>
      <div className="nm-dialog__body">
        <h2 className="nm-dialog__title" id={titleId}>
          «{group.name}» бүлгийг устгах уу?
        </h2>
        {blocked ? (
          <p className="nm-muted">
            Энэ бүлэгт {subgroups} дэд бүлэг байна. Эхлээд дэд бүлгүүдийг өөр бүлэгт зөөх эсвэл устгана уу.
          </p>
        ) : (
          <ul className="gr-dialog__list">
            <li>Машинууд устахгүй, зөвхөн энэ бүлгээс гарна ({group.unit_count} машин).</li>
            <li>Энэ бүлгээр эрх авсан хэрэглэгчид түүний машинуудыг харахаа болино.</li>
            <li>Буцаах боломжгүй.</li>
          </ul>
        )}
        {error && (
          <p className="uf-dialog__error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="nm-dialog__footer">
        <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose} autoFocus>
          {blocked ? 'Хаах' : 'Болих'}
        </button>
        {!blocked && (
          <button
            type="button"
            className="nm-btn nm-btn--danger"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              deleteGroup(group.id).then(onDone, (err: unknown) => {
                setError(onError(err));
                setBusy(false);
              });
            }}
          >
            {busy ? 'Устгаж байна…' : 'Устгах'}
          </button>
        )}
      </div>
    </dialog>
  );
}

function GroupDialog({
  group,
  parent,
  groups,
  allowRoot,
  onClose,
  onDone,
  onError,
}: {
  group: Group | null;
  parent: Group | null;
  groups: readonly Group[];
  allowRoot: boolean;
  onClose: () => void;
  onDone: (g: Group) => void;
  onError: (err: unknown) => string;
}) {
  const ref = useModal(onClose);
  const id = useId();
  const [name, setName] = useState(group?.name ?? '');
  const [code, setCode] = useState(group?.external_id ?? '');
  const [parentId, setParentId] = useState<string>(group ? (group.parent_id ?? '') : (parent?.id ?? ''));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Дээд бүлгийн сонголт: өөрийгөө ба дэд бүлгээ хасна (давталт). Моддын дарааллаар, догол мөртэй.
  const options = useMemo(() => {
    const banned = group ? subtreeOf(groups, group.id) : new Set<string>();
    return buildTree(groups).filter((n) => !banned.has(n.group.id));
  }, [groups, group]);

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    const n = name.trim();
    const c = code.trim();
    if (n === '') errs.name = 'Нэр оруулна уу';
    else if (n.length > 200) errs.name = '200 тэмдэгтээс ихгүй';
    if (c.length > 128) errs.code = '128 тэмдэгтээс ихгүй';
    // Бүлгээр хязгаарлагдсан хэрэглэгч: шинэ бүлэг эсвэл үндсэн түвшинд зөөхөд дээд бүлэг заавал. Өөрт оноосон
    // (дээд бүлэг нь харагдахгүй → parent_id: null) бүлгийн нэрийг солиход шаардахгүй.
    if (parentId === '' && !allowRoot && (group === null || group.parent_id !== null)) {
      errs.parent = 'Дээд бүлэг сонгоно уу';
    }
    setErrors(errs);
    if (Object.keys(errs).length > 0) return;
    const input: GroupInput = {
      name: n,
      external_id: c === '' ? null : c,
      parent_id: parentId === '' ? null : parentId,
    };
    const patch: Partial<GroupInput> =
      group === null
        ? input
        : {
            ...(input.name !== group.name ? { name: input.name } : {}),
            ...(input.external_id !== (group.external_id ?? null) ? { external_id: input.external_id } : {}),
            ...(input.parent_id !== group.parent_id ? { parent_id: input.parent_id } : {}),
          };
    if (group !== null && Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    (group === null ? createGroup(input) : updateGroup(group.id, patch)).then(onDone, (err: unknown) => {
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
            {group ? 'Бүлэг засах' : parent ? `«${parent.name}»-д дэд бүлэг нэмэх` : 'Бүлэг нэмэх'}
          </h2>
          <div className="uf-dialog__fields">
            <label className="nm-field">
              <span className="nm-field__label">Нэр</span>
              <input
                className="nm-input"
                value={name}
                maxLength={220}
                autoFocus
                placeholder="Жишээ нь: Уурхайн төсөл"
                aria-invalid={err('name') ? true : undefined}
                aria-describedby={err('name') ? `${id}-ne` : undefined}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
              {err('name') && (
                <span className="nm-field__error" id={`${id}-ne`}>
                  {err('name')}
                </span>
              )}
            </label>
            <label className="nm-field">
              <span className="nm-field__label">Дээд бүлэг</span>
              <select
                className="nm-select"
                value={parentId}
                aria-invalid={err('parent') ? true : undefined}
                aria-describedby={`${id}-ph`}
                onChange={(e) => {
                  setParentId(e.target.value);
                }}
              >
                {(allowRoot || parentId === '') && <option value="">— Үндсэн түвшин —</option>}
                {options.map((o) => (
                  <option key={o.group.id} value={o.group.id}>
                    {`${'  '.repeat(o.depth)}${o.group.name}`}
                  </option>
                ))}
              </select>
              <span className={err('parent') ? 'nm-field__error' : 'nm-field__hint'} id={`${id}-ph`}>
                {err('parent') ??
                  (group ? 'Өөрийгөө эсвэл дэд бүлгээ сонгох боломжгүй' : 'Дэд бүлэг бол дээд бүлгийг сонгоно')}
              </span>
            </label>
            <label className="nm-field">
              <span className="nm-field__label">Код · заавал биш</span>
              <input
                className="nm-input nm-num"
                value={code}
                maxLength={140}
                spellCheck={false}
                placeholder="ERP-ийн код"
                aria-invalid={err('code') ? true : undefined}
                aria-describedby={`${id}-ch`}
                onChange={(e) => {
                  setCode(e.target.value);
                }}
              />
              <span className={err('code') ? 'nm-field__error' : 'nm-field__hint'} id={`${id}-ch`}>
                {err('code') ?? 'Танай өөр системийн код. Байгууллага дотор давтагдахгүй'}
              </span>
            </label>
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
            {busy ? 'Хадгалж байна…' : group ? 'Хадгалах' : 'Нэмэх'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
