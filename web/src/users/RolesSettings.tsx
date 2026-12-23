'use client';

// Тохиргоо → Үүрэг (M09): анхны үүргүүд өөрчлөгдөхгүй, байгууллага өөрийн үүргийг эрхүүдээс угсарна.
import { useState } from 'react';
import { Confirm, Dialog } from '@/ui/dialogs';
import { Field } from '@/ui/fields';
import { ListState } from './ListState';
import { useList } from './use-list';
import {
  listRoles,
  myPermissions,
  PERMISSION_GROUPS,
  permissionsText,
  removeRole,
  type Role,
  saveRole,
} from './users-api';

const load = async () => {
  const [roles, mine] = await Promise.all([listRoles(), myPermissions()]);
  return { roles, mine };
};
/** `role` — засах үүрэг; `from` — хуулах эх. */
type Open = { what: 'edit'; role: Role | null; from: Role | null } | { what: 'remove'; role: Role };

export default function RolesSettings() {
  const { block, handle, data, failed, refresh } = useList(load);
  const [open, setOpen] = useState<Open | null>(null);
  const [notice, setNotice] = useState('');
  const ready = !block && !failed && data !== null;
  const show = (o: Open) => {
    setNotice('');
    setOpen(o);
  };
  const close = () => {
    setOpen(null);
    void refresh();
  };
  const done = (text: string) => {
    close();
    setNotice(text);
  };

  return (
    <section className="settings-main" aria-labelledby="ro-title">
      <header className="settings-main__head">
        <div>
          <h1 id="ro-title">Үүрэг</h1>
          <p className="nm-muted">
            Үүрэг нь хүн юу хийж чадахыг тодорхойлно. Анхны үүргүүд өөрчлөгдөхгүй; өөр хослол хэрэгтэй бол хуулж
            өөрийнхөө үүргийг үүсгэнэ.
          </p>
        </div>
        {ready && (
          <button
            type="button"
            className="nm-btn nm-btn--primary nm-btn--sm"
            onClick={() => {
              show({ what: 'edit', role: null, from: null });
            }}
          >
            Үүрэг үүсгэх
          </button>
        )}
      </header>
      <p className="settings-main__notice" role="status" aria-live="polite">
        {notice}
      </p>
      <ListState
        block={block}
        loading={data === null}
        failed={failed}
        forbidden="Үүргүүдийг байгууллагын эзэн удирдана"
        retry={() => void refresh()}
      />
      {ready && (
        <div className="ar-scroll">
          <table className="nm-table uf-table ar-table">
            <thead>
              <tr>
                <th>Үүрэг</th>
                <th>Эрх</th>
                <th className="is-num">Хүн</th>
                <th>
                  <span className="nm-sr">Үйлдэл</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.roles.map((r) => (
                <tr key={r.id}>
                  <td>
                    <span className="nm-strong">{r.name}</span>
                    <span className="nm-muted ar-table__text">
                      {r.builtin === null ? 'Өөрийн үүрэг' : 'Анхны үүрэг'}
                    </span>
                  </td>
                  <td className="us-perms">{permissionsText(r.permissions)}</td>
                  <td className="is-num nm-num">{r.users}</td>
                  <td className="is-num uf-table__actions">
                    {r.editable && (
                      <button
                        type="button"
                        className="nm-btn nm-btn--ghost nm-btn--sm"
                        aria-label={`Засах: ${r.name}`}
                        onClick={() => {
                          show({ what: 'edit', role: r, from: null });
                        }}
                      >
                        Засах
                      </button>
                    )}
                    <button
                      type="button"
                      className="nm-btn nm-btn--ghost nm-btn--sm"
                      aria-label={`Хуулах: ${r.name}`}
                      onClick={() => {
                        show({ what: 'edit', role: null, from: r });
                      }}
                    >
                      Хуулах
                    </button>
                    {r.editable && r.users === 0 && (
                      <button
                        type="button"
                        className="nm-btn nm-btn--ghost nm-btn--sm uf-table__del"
                        aria-label={`Устгах: ${r.name}`}
                        onClick={() => {
                          show({ what: 'remove', role: r });
                        }}
                      >
                        Устгах
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open?.what === 'edit' && data !== null && (
        <RoleDialog
          role={open.role}
          from={open.from}
          mine={data.mine}
          onClose={close}
          onError={handle}
          onSaved={(r) => {
            done(`«${r.name}» үүргийг хадгаллаа`);
          }}
        />
      )}
      {open?.what === 'remove' && (
        <Confirm
          title={`«${open.role.name}» үүргийг устгах уу?`}
          text="Энэ үүрэгтэй хүн алга. Дараа нь дахин үүсгэж болно."
          action="Үүргийг устгах"
          run={() => removeRole(open.role.id)}
          onDone={() => {
            done(`«${open.role.name}» үүргийг устгалаа`);
          }}
          onClose={close}
          onError={handle}
        />
      )}
    </section>
  );
}

function RoleDialog({
  role,
  from,
  mine,
  onClose,
  onSaved,
  onError,
}: {
  role: Role | null;
  from: Role | null;
  mine: readonly string[];
  onClose: () => void;
  onSaved: (r: Role) => void;
  onError: (err: unknown) => string;
}) {
  const [name, setName] = useState(role?.name ?? '');
  // Өөрт байхгүй эрхийг хуулж авахгүй: API хүлээж авахгүй.
  const [picked, setPicked] = useState<readonly string[]>(
    () => (role ?? from)?.permissions.filter((x) => mine.includes(x)) ?? [],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (picked.length === 0) {
      setError('Дор хаяж нэг эрх сонгоно уу');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onSaved(await saveRole(role?.id ?? null, { name: name.trim(), permissions: [...picked] }));
    } catch (err) {
      setError(onError(err));
      setBusy(false);
    }
  };
  return (
    <Dialog title={role ? 'Үүрэг засах' : from ? `«${from.name}» үүргээс хуулах` : 'Үүрэг үүсгэх'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="nm-dialog__body uf-dialog__fields ak-form us-form">
          <Field label="Нэр">
            {(id) => (
              <input
                id={id}
                className="nm-input"
                maxLength={100}
                required
                placeholder="Ээлжийн ахлах"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            )}
          </Field>
          {role && role.users > 0 && (
            <p className="nm-muted">Энэ үүрэгтэй {role.users} хүний эрх хадгалмагц өөрчлөгдөнө.</p>
          )}
          {PERMISSION_GROUPS.map((g) => (
            <fieldset key={g.title} className="ak-set">
              <legend className="nm-field__label">{g.title}</legend>
              {g.items.map((i) => (
                <label key={i.id} className="wh-check us-perm">
                  <input
                    type="checkbox"
                    className="nm-check"
                    checked={picked.includes(i.id)}
                    disabled={!mine.includes(i.id)}
                    onChange={(e) => {
                      setPicked(e.target.checked ? [...picked, i.id] : picked.filter((x) => x !== i.id));
                    }}
                  />
                  <span>
                    {i.label}
                    <span className="nm-muted ar-table__text">
                      {mine.includes(i.id) ? i.note : 'Танд энэ эрх байхгүй тул олгох боломжгүй'}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
          ))}
        </div>
        {error && (
          <p className="uf-dialog__error ak-error" role="alert">
            {error}
          </p>
        )}
        <div className="nm-dialog__footer">
          <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
            Болих
          </button>
          <button type="submit" className="nm-btn nm-btn--primary" disabled={busy}>
            {busy ? 'Хадгалж байна…' : role ? 'Хадгалах' : 'Үүсгэх'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
