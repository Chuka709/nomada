'use client';

// Тохиргоо → Хэрэглэгч (M09): ажилтнаа урих, үүрэг, харах машин, хаах, нууц үг ба баталгаажуулах аппыг сэргээх.
import { t } from '@/i18n/t';
import { useEffect, useMemo, useState } from 'react';
import { whenText } from '@/alerts/alert-list';
import { PickList } from '@/alerts/PickList';
import { endUserSessions } from '@/sessions/sessions-api';
import { Confirm, Dialog } from '@/ui/dialogs';
import { Field } from '@/ui/fields';
import { buildTree, type Group, listGroups } from '@/units/groups-api';
import { BriefCard } from './BriefCard';
import { ListState } from './ListState';
import { MfaPolicyCard } from './MfaPolicyCard';
import { UserSessions } from './UserSessions';
import { useList } from './use-list';
import {
  inviteUser,
  listRoles,
  listUsers,
  MAX_USER_GROUPS,
  permissionsText,
  removeUser,
  resetUserMfa,
  type Role,
  searchUsers,
  sendUserLink,
  updateUser,
  type User,
  userMfa,
} from './users-api';

const load = async () => {
  const [users, roles] = await Promise.all([listUsers(), listRoles()]);
  return { users, roles };
};
const SEARCH_FROM = 8;
/** Маягтаас гарч, тусад нь баталгаажуулах үйлдэл. */
type Ask = 'remove' | 'disable' | 'mfa' | 'sessions' | 'signout';
type Open = { what: 'edit'; user: User | null } | { what: Ask; user: User };

export default function UsersSettings() {
  const { block, handle, data, failed, refresh } = useList(load);
  const [open, setOpen] = useState<Open | null>(null);
  const [notice, setNotice] = useState('');
  const [q, setQ] = useState('');
  const now = new Date();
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
  const users = data === null ? [] : searchUsers(data.users, q);
  const ready = !block && !failed && data !== null;

  return (
    <section className="settings-main" aria-labelledby="us-title">
      <header className="settings-main__head">
        <div>
          <h1 id="us-title">{t('Хэрэглэгч')}</h1>
          <p className="nm-muted">
            {t(
              'Ажилтан бүр өөрийн и-мэйлээр нэвтэрнэ. Юу хийхийг нь үүргээр, аль машиныг харахыг нь бүлгээр хязгаарлана.',
            )}
          </p>
        </div>
        {ready && (
          <button
            type="button"
            className="nm-btn nm-btn--primary nm-btn--sm"
            onClick={() => {
              show({ what: 'edit', user: null });
            }}
          >
            {t('Хэрэглэгч урих')}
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
        forbidden={t('Хэрэглэгчдийг байгууллагын эзэн удирдана')}
        retry={() => void refresh()}
      />
      {ready && data.users.length > SEARCH_FROM && (
        <input
          type="search"
          className="nm-input us-search"
          placeholder={t('Нэр, и-мэйл, үүргээр хайх')}
          aria-label={t('Хэрэглэгч хайх')}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
          }}
        />
      )}
      {ready && users.length === 0 && <p className="nm-muted">{t('Ийм хэрэглэгч олдсонгүй')}</p>}
      {ready && users.length > 0 && (
        <div className="ar-scroll">
          <table className="nm-table uf-table ar-table">
            <thead>
              <tr>
                <th>{t('Хэрэглэгч#нэг')}</th>
                <th>{t('Үүрэг, харах машин')}</th>
                <th>{t('Төлөв')}</th>
                <th>
                  <span className="nm-sr">{t('Үйлдэл')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} className={u.status === 'disabled' ? 'is-off' : undefined}>
                  <td>
                    <span className="nm-strong">{u.display_name}</span>
                    {u.self && <span className="nm-muted"> {t('(та)')}</span>}
                    {u.email !== u.display_name && <span className="nm-muted ar-table__text us-email">{u.email}</span>}
                  </td>
                  <td>
                    {u.role.name}
                    <span className="nm-muted ar-table__text">{groupsText(u)}</span>
                  </td>
                  <td>
                    <UserStatus u={u} now={now} />
                  </td>
                  <td className="is-num uf-table__actions">
                    {(u.editable || u.self) && (
                      <button
                        type="button"
                        className="nm-btn nm-btn--ghost nm-btn--sm"
                        aria-label={t('Засах: {0}', u.display_name)}
                        onClick={() => {
                          show({ what: 'edit', user: u });
                        }}
                      >
                        {t('Засах')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {ready && <BriefCard users={data.users} onError={handle} onChanged={() => void refresh()} />}
      {ready && <MfaPolicyCard onError={handle} />}

      {open?.what === 'edit' && data !== null && (
        <UserDialog
          user={open.user}
          roles={data.roles}
          onClose={close}
          onDone={done}
          onError={handle}
          onAsk={(what, user) => {
            show({ what, user });
          }}
        />
      )}
      {open?.what === 'disable' && (
        <Confirm
          key="disable"
          title={t('{0}-ийн нэвтрэхийг хаах уу?', open.user.display_name)}
          text={t(
            'Бүх төхөөрөмжөөсөө тэр даруй гарч, дахин нэвтэрч чадахгүй. Хийсэн ажлынх нь түүх үлдэнэ. Дараа нь эргүүлж нээж болно.',
          )}
          action={t('Нэвтрэхийг хаах')}
          run={() => updateUser(open.user.id, { status: 'disabled' })}
          onDone={() => {
            done(t('{0}: нэвтрэх эрхийг хаалаа', open.user.display_name));
          }}
          onClose={close}
          onError={handle}
        />
      )}
      {open?.what === 'sessions' && (
        <UserSessions
          user={open.user}
          onClose={close}
          onEndAll={() => {
            show({ what: 'signout', user: open.user });
          }}
          onError={handle}
        />
      )}
      {open?.what === 'signout' && (
        <Confirm
          key="signout"
          title={t('{0}: бүх төхөөрөмжөөс гаргах уу?', open.user.display_name)}
          text={t(
            'Хадгалаагүй ажил нь алдагдаж, анхааруулгын мэдэгдэл очихоо болино. Бүртгэл нь хаагдахгүй: нууц үгээрээ дахин нэвтэрнэ.',
          )}
          action={t('Бүгдийг гаргах')}
          run={() => endUserSessions(open.user.id)}
          onDone={() => {
            done(t('{0}: бүх төхөөрөмжөөс гаргалаа', open.user.display_name));
          }}
          onClose={close}
          onError={handle}
        />
      )}
      {open?.what === 'mfa' && (
        <Confirm
          key="mfa"
          title={t('{0}: баталгаажуулах аппыг салгах уу?', open.user.display_name)}
          text={
            open.user.mfa_required
              ? t(
                  'Бүх төхөөрөмжөөсөө гарна. Дараагийн нэвтрэлтэд шинэ утсан дээрээ аппаа дахин холбоно. Хүсэлт нь үнэхээр өөрөөс нь ирсэн эсэхийг утсаар лавлаарай.',
                )
              : t(
                  'Бүх төхөөрөмжөөсөө гарна. Дахин холбох хүртлээ зөвхөн нууц үгээр нэвтэрнэ. Хүсэлт нь үнэхээр өөрөөс нь ирсэн эсэхийг утсаар лавлаарай.',
                )
          }
          action={t('Аппыг салгах')}
          run={() => resetUserMfa(open.user.id)}
          onDone={() => {
            done(t('{0}: баталгаажуулах аппыг салгалаа', open.user.display_name));
          }}
          onClose={close}
          onError={handle}
        />
      )}
      {open?.what === 'remove' && (
        <Confirm
          key="remove"
          title={t('{0}-ийн урилгыг цуцлах уу?', open.user.display_name)}
          text={t('Илгээсэн холбоос ажиллахаа болино. Дараа нь дахин урьж болно.')}
          action={t('Урилгыг цуцлах')}
          run={() => removeUser(open.user.id)}
          onDone={() => {
            done(t('{0}: урилгыг цуцаллаа', open.user.display_name));
          }}
          onClose={close}
          onError={handle}
        />
      )}
    </section>
  );
}

function groupsText(u: User): string {
  if (u.groups === null) return t('Бүх машин');
  return u.groups.length === 0 ? t('Бүлэг нь устсан тул машин харахгүй') : u.groups.map((g) => g.name).join(', ');
}

function UserStatus({ u, now }: { u: User; now: Date }) {
  if (u.status === 'disabled') return <>{t('Хаалттай')}</>;
  if (u.status === 'invited') {
    return (
      <>
        {t('Урилга хүлээгдэж байна')}
        {u.invited_at && (
          <span className="nm-muted ar-table__text nm-num">{t('Урьсан {0}', whenText(u.invited_at, now))}</span>
        )}
      </>
    );
  }
  return (
    <>
      {t('Идэвхтэй#хэрэглэгч')}
      <span className="nm-muted ar-table__text nm-num">
        {u.last_seen_at ? t('Сүүлд {0}', whenText(u.last_seen_at, now)) : t('Хараахан нэвтрээгүй')}
      </span>
    </>
  );
}

function UserDialog({
  user,
  roles,
  onClose,
  onDone,
  onError,
  onAsk,
}: {
  user: User | null;
  roles: Role[];
  onClose: () => void;
  onDone: (notice: string) => void;
  onError: (err: unknown) => string;
  onAsk: (what: Ask, user: User) => void;
}) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState(user?.display_name ?? '');
  const [roleId, setRoleId] = useState(user?.role.id ?? '');
  const [all, setAll] = useState(user === null || user.groups === null);
  const [groupIds, setGroupIds] = useState<string[]>(() => user?.groups?.map((g) => g.id) ?? []);
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const role = roles.find((r) => r.id === roleId);
  // Хэрэглэгч удирдах хүн бүх машиныг харна (API-ийн дүрэм).
  const wholeFleet = role?.permissions.includes('users.manage') ?? false;
  const limited = !all && !wholeFleet;
  const self = user?.self ?? false;

  useEffect(() => {
    if (!limited || groups) return;
    let cancelled = false;
    listGroups().then(
      (list) => {
        if (!cancelled) setGroups(list);
      },
      (err: unknown) => {
        if (!cancelled) setError(onError(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [limited, groups, onError]);
  const options = useMemo(
    () =>
      groups &&
      buildTree(groups).map((n) => ({
        id: n.group.id,
        name: n.group.name,
        note: t('{0} машин', String(n.group.unit_count)),
        depth: n.depth,
      })),
    [groups],
  );

  const submit = async () => {
    if (limited && groupIds.length === 0) {
      setError(t('Дор хаяж нэг бүлэг сонгоно уу'));
      return;
    }
    setBusy(true);
    setError(null);
    const input = { display_name: name.trim(), role_id: roleId, group_ids: limited ? groupIds : null };
    try {
      if (user) {
        await updateUser(user.id, self ? { display_name: input.display_name } : input);
        onDone(t('{0}: хадгаллаа', input.display_name));
      } else {
        const r = await inviteUser({ ...input, email: email.trim() });
        onDone(
          r.email_sent
            ? t('{0} хаяг руу урилга илгээлээ. Холбоос 3 хоног хүчинтэй', r.user.email)
            : t(
                '{0} бүртгэгдлээ. И-мэйл явсныг баталж чадсангүй: ирээгүй бол «Засах» цонхноос урилгыг дахин илгээнэ үү',
                r.user.email,
              ),
        );
      }
    } catch (err) {
      setError(onError(err));
      setBusy(false);
    }
  };

  return (
    <Dialog title={user ? user.display_name : t('Хэрэглэгч урих')} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="nm-dialog__body uf-dialog__fields ak-form us-form">
          {user ? (
            <p className="nm-muted us-email">{user.email}</p>
          ) : (
            <Field label={t('И-мэйл')} hint={t('Нууц үгээ тавих холбоос энэ хаяг руу очно')}>
              {(id) => (
                <input
                  id={id}
                  type="email"
                  className="nm-input"
                  maxLength={254}
                  required
                  autoComplete="off"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                  }}
                />
              )}
            </Field>
          )}
          <Field label={t('Нэр#хүн')}>
            {(id) => (
              <input
                id={id}
                className="nm-input"
                maxLength={200}
                required
                autoComplete="off"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            )}
          </Field>
          {self ? (
            <p className="nm-muted">{t('Өөрийнхөө үүрэг, эрхийг өөрчлөх боломжгүй. Өөр эзэн хэрэглэгч өөрчилнө.')}</p>
          ) : (
            <>
              <Field label={t('Үүрэг#нэг')} hint={role ? permissionsText(role.permissions) : undefined}>
                {(id) => (
                  <select
                    id={id}
                    className="nm-select"
                    required
                    value={roleId}
                    onChange={(e) => {
                      setRoleId(e.target.value);
                    }}
                  >
                    <option value="" disabled>
                      {t('Сонгоно уу')}
                    </option>
                    {roles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              {role?.mfa_required && (
                <p className="nm-muted">
                  {t('Байгууллагын бодлогоор хоёр шатлалт нэвтрэлт заавал: анхны нэвтрэлтдээ утсандаа апп холбоно.')}
                </p>
              )}
              <fieldset className="ak-set">
                <legend className="nm-field__label">{t('Харах машин')}</legend>
                {wholeFleet ? (
                  <p className="nm-muted">{t('Бүх машин. Хэрэглэгч удирдах эрхтэй хүнийг бүлгээр хязгаарлахгүй.')}</p>
                ) : (
                  <div className="nm-segmented">
                    {[true, false].map((v) => (
                      <button
                        key={String(v)}
                        type="button"
                        aria-pressed={all === v}
                        onClick={() => {
                          setAll(v);
                        }}
                      >
                        {v ? t('Бүх машин') : t('Сонгосон бүлэг')}
                      </button>
                    ))}
                  </div>
                )}
                {limited && (
                  <PickList
                    label={t('Бүлэг#олон')}
                    hint={t('Дэд бүлгийн машин ч харагдана')}
                    options={options}
                    value={groupIds}
                    max={MAX_USER_GROUPS}
                    empty={t('Бүлэг үүсгээгүй байна')}
                    onChange={setGroupIds}
                  />
                )}
              </fieldset>
            </>
          )}
          {user && !self && <Access user={user} onDone={onDone} onError={onError} onAsk={onAsk} />}
        </div>
        {error && (
          <p className="uf-dialog__error ak-error" role="alert">
            {error}
          </p>
        )}
        <div className="nm-dialog__footer">
          <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
            {t('Болих')}
          </button>
          <button type="submit" className="nm-btn nm-btn--primary" disabled={busy}>
            {user ? (busy ? t('Хадгалж байна…') : t('Хадгалах')) : busy ? t('Илгээж байна…') : t('Урилга илгээх')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** Нэвтрэлтийн тусламж: холбоос дахин илгээх, баталгаажуулах апп салгах, хаах. Маягтын «Хадгалах»-аас үл хамаарна. */
function Access({
  user,
  onDone,
  onError,
  onAsk,
}: {
  user: User;
  onDone: (notice: string) => void;
  onError: (err: unknown) => string;
  onAsk: (what: Ask, user: User) => void;
}) {
  const [mfa, setMfa] = useState<boolean | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const active = user.status === 'active';
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    userMfa(user.id).then(
      (v) => {
        if (!cancelled) setMfa(v);
      },
      () => {
        if (!cancelled) setMfa(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [user.id, active]);
  const run = (work: () => Promise<unknown>, ok: () => void) => {
    setBusy(true);
    setNote(null);
    work()
      .then(ok, (err: unknown) => {
        setNote({ text: onError(err), bad: true });
      })
      .finally(() => {
        setBusy(false);
      });
  };
  const button = (label: string, onClick: () => void, danger = false) => (
    <button
      type="button"
      className={`nm-btn nm-btn--sm ${danger ? 'nm-btn--ghost uf-table__del' : 'nm-btn--secondary'}`}
      disabled={busy}
      onClick={onClick}
    >
      {label}
    </button>
  );

  return (
    <fieldset className="ak-set us-access">
      <legend className="nm-field__label">{t('Нэвтрэлт')}</legend>
      {user.status === 'disabled' ? (
        <div className="us-access__row">
          <span>{t('Нэвтрэх эрх хаалттай')}</span>
          {button(t('Эргүүлж нээх'), () => {
            run(
              () => updateUser(user.id, { status: 'active' }),
              () => {
                onDone(t('{0}: нэвтрэх эрхийг нээлээ', user.display_name));
              },
            );
          })}
        </div>
      ) : (
        <>
          <div className="us-access__row">
            <span>{active ? t('Нууц үгээ мартсан бол') : t('Урилгаа хараахан хүлээж аваагүй')}</span>
            {button(active ? t('Холбоос илгээх') : t('Урилгыг дахин илгээх'), () => {
              run(
                () => sendUserLink(user.id),
                () => {
                  setNote({ text: t('{0} хаяг руу холбоос илгээлээ', user.email), bad: false });
                },
              );
            })}
          </div>
          {active && (
            <div className="us-access__row">
              <span>
                {t(
                  'Хоёр шатлалт нэвтрэлт: {0}',
                  mfa === undefined
                    ? '…'
                    : mfa === null
                      ? t('мэдэх боломжгүй байна')
                      : mfa
                        ? t('асаалттай#нэвтрэлт')
                        : t('тохируулаагүй'),
                )}
              </span>
              {mfa &&
                button(t('Аппыг салгах'), () => {
                  onAsk('mfa', user);
                })}
            </div>
          )}
          {active && (
            <div className="us-access__row">
              <span>{t('Утас, компьютераа гээсэн бол')}</span>
              {button(t('Төхөөрөмжүүдийг харах'), () => {
                onAsk('sessions', user);
              })}
            </div>
          )}
          <div className="us-access__row">
            <span>{active ? t('Ажлаас гарсан бол') : t('Буруу хаяг руу илгээсэн бол')}</span>
            {button(
              active ? t('Нэвтрэхийг хаах') : t('Урилгыг цуцлах'),
              () => {
                onAsk(active ? 'disable' : 'remove', user);
              },
              true,
            )}
          </div>
        </>
      )}
      <p className={note?.bad ? 'wh-bad' : 'nm-muted'} role="status" aria-live="polite">
        {note?.text}
      </p>
    </fieldset>
  );
}
