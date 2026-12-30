'use client';

// Тохиргоо → Машины бүлэг (M06). Мод хэлбэрийн жагсаалт: бүлэг, дэд бүлэг үүсгэх, нэр/код/дээд бүлэг засах,
// устгах. Засах эрхгүй (units.configure) хэрэглэгч зөвхөн харна. Бүлгээр хязгаарлагдсан хэрэглэгч үндсэн түвшинд
// бүлэг үүсгэхгүй (API ч мөрдүүлнэ).
import { t } from '@/i18n/t';
import { type SyntheticEvent, useCallback, useEffect, useId, useMemo, useState } from 'react';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { toLogin } from '@/shell/to-login';
import { useModal } from '@/ui/use-modal';
import {
  type Access,
  addGroupUnits,
  type BriefUnit,
  buildTree,
  createGroup,
  deleteGroup,
  type Group,
  type GroupInput,
  GroupsError,
  listBriefUnits,
  listGroups,
  loadAccess,
  matchUnits,
  removeGroupUnit,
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
  | { mode: 'units'; group: Group }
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
    return t('Алдаа гарлаа. Дахин оролдоно уу');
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
          <h1 id="gr-title">{t('Машины бүлэг')}</h1>
          <p className="nm-muted">
            {t(
              'Машинуудыг салбар, төсөл, хариуцагчаар бүлэглэнэ. Хэрэглэгчийн эрхийг бүлгээр хязгаарлавал тэр хэрэглэгч бүлэг ба дэд бүлгүүдийн машиныг л харна.',
            )}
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
            {t('Бүлэг нэмэх')}
          </button>
        )}
      </header>

      <p className="settings-main__notice" role="status" aria-live="polite">
        {notice}
      </p>

      {load.state === 'blocked' && <TenantBlockedNotice block={load.block} />}
      {load.state === 'loading' && <p className="nm-muted">{t('Ачаалж байна…')}</p>}
      {load.state === 'error' && (
        <div className="nm-empty" role="alert">
          <p>{load.message}</p>
          <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" onClick={() => void refresh()}>
            {t('Дахин оролдох')}
          </button>
        </div>
      )}
      {load.state === 'ready' && groups.length === 0 && (
        <div className="nm-empty">
          <p className="nm-strong">{t('Бүлэг алга')}</p>
          <p className="nm-muted">
            {canAddRoot
              ? t('«Бүлэг нэмэх» товчоор жишээ нь «Улаанбаатар» эсвэл «Уурхайн төсөл» бүлэг үүсгэнэ үү.')
              : t('Байгууллагын эзэн эсвэл паркийн менежер бүлэг үүсгэж болно.')}
          </p>
        </div>
      )}
      {load.state === 'ready' && groups.length > 0 && (
        <table className="nm-table gr-table">
          <thead>
            <tr>
              <th>{t('Нэр')}</th>
              <th>{t('Код')}</th>
              <th className="is-num">{t('Машин#олон')}</th>
              {access.canEdit && (
                <th className="is-num">
                  <span className="nm-sr">{t('Үйлдэл')}</span>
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
                    {children > 0 && <span className="nm-muted gr-table__sub">{t('· {0} дэд', children)}</span>}
                  </span>
                </td>
                <td className={g.external_id ? undefined : 'nm-muted'}>
                  {g.external_id ? <code className="uf-table__key">{g.external_id}</code> : '—'}
                </td>
                <td className="is-num">
                  <button
                    type="button"
                    className="nm-btn nm-btn--ghost nm-btn--sm nm-num"
                    aria-label={t('«{0}» бүлгийн машинууд ({1})', g.name, String(g.unit_count))}
                    onClick={() => {
                      open({ mode: 'units', group: g });
                    }}
                  >
                    {g.unit_count}
                  </button>
                </td>
                {access.canEdit && (
                  <td className="is-num uf-table__actions">
                    <button
                      type="button"
                      className="nm-btn nm-btn--ghost nm-btn--sm"
                      onClick={() => {
                        open({ mode: 'new', parent: g });
                      }}
                    >
                      {t('Дэд бүлэг')}
                    </button>
                    <button
                      type="button"
                      className="nm-btn nm-btn--ghost nm-btn--sm"
                      onClick={() => {
                        open({ mode: 'edit', group: g });
                      }}
                    >
                      {t('Засах')}
                    </button>
                    <button
                      type="button"
                      className="nm-btn nm-btn--ghost nm-btn--sm uf-table__del"
                      onClick={() => {
                        open({ mode: 'delete', group: g, children });
                      }}
                    >
                      {t('Устгах')}
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {editing?.mode === 'units' && (
        <UnitsDialog
          group={editing.group}
          canEdit={access.canEdit}
          unitAccess={access.unitAccess}
          onClose={() => {
            setEditing(null);
            void refresh();
          }}
          onError={handle}
        />
      )}
      {editing?.mode === 'delete' && (
        <DeleteDialog
          group={editing.group}
          subgroups={editing.children}
          onClose={close}
          onError={handle}
          onDone={() => void saved(t('«{0}» бүлгийг устгалаа', editing.group.name))}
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
          onDone={(g) => void saved(editing.mode === 'new' ? t('«{0}» бүлэг нэмэгдлээ', g.name) : t('Хадгаллаа'))}
        />
      )}
    </section>
  );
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
          {t('«{0}» бүлгийг устгах уу?', group.name)}
        </h2>
        {blocked ? (
          <p className="nm-muted">
            {t('Энэ бүлэгт {0} дэд бүлэг байна. Эхлээд дэд бүлгүүдийг өөр бүлэгт зөөх эсвэл устгана уу.', subgroups)}
          </p>
        ) : (
          <ul className="gr-dialog__list">
            <li>{t('Машинууд устахгүй, зөвхөн энэ бүлгээс гарна ({0} машин).', group.unit_count)}</li>
            <li>{t('Энэ бүлгээр эрх авсан хэрэглэгчид түүний машинуудыг харахаа болино.')}</li>
            <li>{t('Буцаах боломжгүй.')}</li>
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
          {blocked ? t('Хаах') : t('Болих')}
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
            {busy ? t('Устгаж байна…') : t('Устгах')}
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
    if (n === '') errs.name = t('Нэр оруулна уу');
    else if (n.length > 200) errs.name = t('200 тэмдэгтээс ихгүй');
    if (c.length > 128) errs.code = t('128 тэмдэгтээс ихгүй');
    // Бүлгээр хязгаарлагдсан хэрэглэгч: шинэ бүлэг эсвэл үндсэн түвшинд зөөхөд дээд бүлэг заавал. Өөрт оноосон
    // (дээд бүлэг нь харагдахгүй → parent_id: null) бүлгийн нэрийг солиход шаардахгүй.
    if (parentId === '' && !allowRoot && (group === null || group.parent_id !== null)) {
      errs.parent = t('Дээд бүлэг сонгоно уу');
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
            {group ? t('Бүлэг засах') : parent ? t('«{0}»-д дэд бүлэг нэмэх', parent.name) : t('Бүлэг нэмэх')}
          </h2>
          <div className="uf-dialog__fields">
            <label className="nm-field">
              <span className="nm-field__label">{t('Нэр')}</span>
              <input
                className="nm-input"
                value={name}
                maxLength={220}
                autoFocus
                placeholder={t('Жишээ нь: Уурхайн төсөл')}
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
              <span className="nm-field__label">{t('Дээд бүлэг')}</span>
              <select
                className="nm-select"
                value={parentId}
                aria-invalid={err('parent') ? true : undefined}
                aria-describedby={`${id}-ph`}
                onChange={(e) => {
                  setParentId(e.target.value);
                }}
              >
                {(allowRoot || parentId === '') && <option value="">{t('— Үндсэн түвшин —')}</option>}
                {options.map((o) => (
                  <option key={o.group.id} value={o.group.id}>
                    {`${'  '.repeat(o.depth)}${o.group.name}`}
                  </option>
                ))}
              </select>
              <span className={err('parent') ? 'nm-field__error' : 'nm-field__hint'} id={`${id}-ph`}>
                {err('parent') ??
                  (group ? t('Өөрийгөө эсвэл дэд бүлгээ сонгох боломжгүй') : t('Дэд бүлэг бол дээд бүлгийг сонгоно'))}
              </span>
            </label>
            <label className="nm-field">
              <span className="nm-field__label">{t('Код · заавал биш')}</span>
              <input
                className="nm-input nm-num"
                value={code}
                maxLength={140}
                spellCheck={false}
                placeholder={t('ERP-ийн код')}
                aria-invalid={err('code') ? true : undefined}
                aria-describedby={`${id}-ch`}
                onChange={(e) => {
                  setCode(e.target.value);
                }}
              />
              <span className={err('code') ? 'nm-field__error' : 'nm-field__hint'} id={`${id}-ch`}>
                {err('code') ?? t('Танай өөр системийн код. Байгууллага дотор давтагдахгүй')}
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
            {t('Болих')}
          </button>
          <button type="submit" className="nm-btn nm-btn--primary" disabled={busy}>
            {busy ? t('Хадгалж байна…') : group ? t('Хадгалах') : t('Нэмэх')}
          </button>
        </div>
      </form>
    </dialog>
  );
}

const SHOWN = 200;

/** Бүлгийн шууд гишүүн машинууд ба бусад харагдах машин: хайх, нэмэх, хасах. Хаахад бүлгийн тоо шинэчлэгдэнэ. */
function UnitsDialog({
  group,
  canEdit,
  unitAccess,
  onClose,
  onError,
}: {
  group: Group;
  canEdit: boolean;
  unitAccess: Access['unitAccess'];
  onClose: () => void;
  onError: (err: unknown) => string;
}) {
  const ref = useModal(onClose);
  const id = useId();
  const [units, setUnits] = useState<BriefUnit[] | null>(null);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listBriefUnits().then(
      (list) => {
        if (!cancelled) setUnits(list);
      },
      (err: unknown) => {
        if (!cancelled) setError(onError(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [onError]);

  const members = useMemo(
    () =>
      matchUnits(
        (units ?? []).filter((u) => u.group_ids.includes(group.id)),
        q,
      ),
    [units, group.id, q],
  );
  const others = useMemo(
    () =>
      matchUnits(
        (units ?? []).filter((u) => !u.group_ids.includes(group.id)),
        q,
      ),
    [units, group.id, q],
  );
  const total = units?.filter((u) => u.group_ids.includes(group.id)).length ?? group.unit_count;

  const setMember = (ids: ReadonlySet<string>, on: boolean) => {
    setUnits((list) =>
      (list ?? []).map((u) =>
        ids.has(u.id)
          ? {
              ...u,
              group_ids: on ? [...new Set([...u.group_ids, group.id])] : u.group_ids.filter((x) => x !== group.id),
            }
          : u,
      ),
    );
  };
  const add = () => {
    const ids = [...picked];
    setBusy(true);
    setError(null);
    addGroupUnits(group.id, ids).then(
      (n) => {
        setMember(new Set(ids), true);
        setPicked(new Set());
        setStatus(t('{0} машин нэмэгдлээ', String(n)));
        setBusy(false);
      },
      (err: unknown) => {
        setError(onError(err));
        setBusy(false);
      },
    );
  };
  const remove = (u: BriefUnit) => {
    setBusy(true);
    setError(null);
    removeGroupUnit(group.id, u.id)
      // Бүлгээр хязгаарлагдсан хэрэглэгч хассаны дараа машиныг харахаа больж болно — жагсаалтыг API-аас дахин авч,
      // харагдахгүй болсныг «Нэмэх» жагсаалтаас хасна (эс бөгөөс дахин нэмэхэд алдаа гарна).
      .then(() => (unitAccess === 'groups' ? listBriefUnits() : null))
      .then(
        (fresh) => {
          if (fresh) setUnits(fresh);
          else setMember(new Set([u.id]), false);
          setStatus(t('«{0}» бүлгээс гарлаа', u.name));
          setBusy(false);
        },
        (err: unknown) => {
          setError(onError(err));
          setBusy(false);
        },
      );
  };
  const toggle = (uid: string) => {
    setPicked((s) => {
      const next = new Set(s);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };

  const label = (u: BriefUnit) => (
    <span className="gu-row__name">
      <span className={u.active === false ? 'nm-muted' : 'nm-strong'}>{u.name}</span>
      {u.plate_number && <span className="nm-num nm-muted">{u.plate_number}</span>}
      {u.active === false && <span className="nm-tag">{t('Зогсоосон')}</span>}
    </span>
  );

  return (
    <dialog ref={ref} className="nm-dialog uf-dialog gu-dialog" aria-labelledby={`${id}-t`}>
      <div className="nm-dialog__body">
        <h2 className="nm-dialog__title" id={`${id}-t`}>
          {t('«{0}» · {1} машин', group.name, total)}
        </h2>
        <p className="nm-muted gu-dialog__hint">
          {t('Зөвхөн энэ бүлгийн шууд гишүүд. Дэд бүлгийн машинууд тэнд харагдана.')}
        </p>
        <input
          className="nm-input"
          type="search"
          value={q}
          autoFocus
          placeholder={t('Нэр эсвэл улсын дугаараар хайх')}
          aria-label={t('Машин хайх')}
          onChange={(e) => {
            setQ(e.target.value);
          }}
        />
        <p className="settings-main__notice" role="status" aria-live="polite">
          {status}
        </p>
        {error && (
          <p className="uf-dialog__error" role="alert">
            {error}
          </p>
        )}
        {units === null && !error && <p className="nm-muted">{t('Ачаалж байна…')}</p>}
        {units !== null && (
          <div className="gu-dialog__lists">
            <section aria-label={t('Бүлгийн машинууд')}>
              <h3 className="gu-dialog__h">{t('Энэ бүлэгт · {0}', members.length)}</h3>
              {members.length === 0 ? (
                <p className="nm-muted">{q ? t('Хайлтад тохирох машин алга') : t('Машин алга')}</p>
              ) : (
                <ul className="gu-list">
                  {members.slice(0, SHOWN).map((u) => (
                    <li key={u.id} className="gu-row">
                      {label(u)}
                      {canEdit && (
                        <button
                          type="button"
                          className="nm-btn nm-btn--ghost nm-btn--sm uf-table__del"
                          disabled={busy}
                          aria-label={t('«{0}»-г бүлгээс хасах', u.name)}
                          onClick={() => {
                            remove(u);
                          }}
                        >
                          {t('Хасах')}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {members.length > SHOWN && (
                <p className="nm-muted">{t('Эхний {0} харагдаж байна — хайлтаар нарийсгана уу', SHOWN)}</p>
              )}
            </section>
            {canEdit && (
              <section aria-label={t('Нэмэх боломжтой машинууд')}>
                <h3 className="gu-dialog__h">{t('Нэмэх · {0}', others.length)}</h3>
                {others.length === 0 ? (
                  <p className="nm-muted">{q ? t('Хайлтад тохирох машин алга') : t('Бүх машин энэ бүлэгт байна')}</p>
                ) : (
                  <ul className="gu-list">
                    {others.slice(0, SHOWN).map((u) => (
                      <li key={u.id} className="gu-row">
                        <label className="gu-row__pick">
                          <input
                            type="checkbox"
                            checked={picked.has(u.id)}
                            onChange={() => {
                              toggle(u.id);
                            }}
                          />
                          {label(u)}
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
                {others.length > SHOWN && (
                  <p className="nm-muted">{t('Эхний {0} харагдаж байна — хайлтаар нарийсгана уу', SHOWN)}</p>
                )}
              </section>
            )}
          </div>
        )}
      </div>
      <div className="nm-dialog__footer">
        <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
          {t('Хаах')}
        </button>
        {canEdit && (
          <button type="button" className="nm-btn nm-btn--primary" disabled={busy || picked.size === 0} onClick={add}>
            {picked.size > 0 ? t('{0} машин нэмэх', String(picked.size)) : t('Машин нэмэх')}
          </button>
        )}
      </div>
    </dialog>
  );
}
