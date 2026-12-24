'use client';

// Тохиргоо → API түлхүүр: TMS, ERP зэрэг гадны систем захиалгаа шууд илгээх, унших (docs/16, ADR-0021 §8).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { whenText } from '@/alerts/alert-list';
import { PickList } from '@/alerts/PickList';
import { GeofencesError } from '@/geofences/geofence-api';
import { SecretBox } from '@/notifications/SecretBox';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { Confirm, Dialog } from '@/ui/dialogs';
import { Field } from '@/ui/fields';
import { buildTree, type Group, listGroups } from '@/units/groups-api';
import {
  type ApiKey,
  createApiKey,
  type Expiry,
  EXPIRY_LABEL,
  expiresAt,
  listApiKeys,
  type Made,
  MAX_GROUPS,
  MAX_IPS,
  parseIps,
  revokeApiKey,
  rotateApiKey,
  SCOPE_GROUPS,
  SCOPE_LABEL,
  scopeLines,
  SCOPES,
  updateApiKey,
} from './api-keys-api';
import { UsageDialog } from './UsageDialog';
import { count } from './usage';

type Open =
  | { what: 'edit'; key: ApiKey | null }
  | { what: 'secret'; made: Made }
  | { what: 'rotate' | 'revoke' | 'usage'; key: ApiKey };

export default function ApiKeysSettings() {
  const { block, handle } = useSettingsErrors();
  const [keys, setKeys] = useState<ApiKey[] | null>(null);
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [notice, setNotice] = useState('');

  const refresh = useCallback(
    () =>
      listApiKeys().then(
        (list) => {
          setKeys(list);
          setFailed(null);
        },
        (err: unknown) => {
          setFailed({ text: handle(err), forbidden: err instanceof GeofencesError && err.status === 403 });
        },
      ),
    [handle],
  );
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const show = (o: Open) => {
    setNotice('');
    setOpen(o);
  };
  const close = () => {
    setOpen(null);
    void refresh();
  };
  const now = new Date();

  return (
    <section className="settings-main" aria-labelledby="ak-title">
      <header className="settings-main__head">
        <div>
          <h1 id="ak-title">API түлхүүр</h1>
          <p className="nm-muted">
            ERP, TMS систем тань энэ түлхүүрээр машины байршил, зам, анхааруулгыг уншиж, захиалгаа шууд илгээнэ. Систем
            бүрд тусдаа түлхүүр үүсгэвэл нэгийг нь цуцлахад бусад нь хэвийн ажиллана.
          </p>
        </div>
        {keys !== null && !block && (
          <button
            type="button"
            className="nm-btn nm-btn--primary nm-btn--sm"
            onClick={() => {
              show({ what: 'edit', key: null });
            }}
          >
            Түлхүүр үүсгэх
          </button>
        )}
      </header>
      <p className="settings-main__notice" role="status" aria-live="polite">
        {notice}
      </p>
      {block && <TenantBlockedNotice block={block} />}
      {!block && keys === null && failed === null && <p className="nm-muted">Ачаалж байна…</p>}
      {!block && failed !== null && (
        <div className="nm-empty" role="alert">
          <p>{failed.forbidden ? 'API түлхүүрийг байгууллагын эзэн удирдана' : failed.text}</p>
          {!failed.forbidden && (
            <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" onClick={() => void refresh()}>
              Дахин оролдох
            </button>
          )}
        </div>
      )}
      {!block && keys?.length === 0 && (
        <div className="nm-empty">
          <p className="nm-strong">API түлхүүр алга</p>
          <p className="nm-muted">Nomada-г өөр системтэй холбохгүй бол энэ хэсэг хэрэггүй.</p>
        </div>
      )}
      {!block && keys !== null && keys.length > 0 && (
        <div className="ar-scroll">
          <table className="nm-table uf-table ar-table">
            <thead>
              <tr>
                <th>Түлхүүр</th>
                <th>Эрх</th>
                <th>Төлөв</th>
                <th>30 хоногийн хэрэглээ</th>
                <th>
                  <span className="nm-sr">Үйлдэл</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {keys.map((k) => (
                <tr key={k.id} className={k.status === 'active' ? undefined : 'is-off'}>
                  <td>
                    <span className="nm-strong">{k.name}</span>
                    <span className="uf-table__key ar-table__text ak-nowrap">nmd_…{k.hint}</span>
                  </td>
                  <td>
                    {scopeLines(k.scopes).map((line) => (
                      <span key={line} className="ak-line">
                        {line}
                      </span>
                    ))}
                    <span className="nm-muted ar-table__text">{limitsText(k)}</span>
                  </td>
                  <td>
                    <KeyStatus k={k} now={now} />
                  </td>
                  <td>
                    <button
                      type="button"
                      className="ak-use nm-num"
                      aria-label={`${k.name}: ${count(k.usage_30d.requests)} хүсэлт, хэрэглээг харах`}
                      onClick={() => {
                        show({ what: 'usage', key: k });
                      }}
                    >
                      {count(k.usage_30d.requests)} хүсэлт
                    </button>
                    {k.usage_30d.errors > 0 && (
                      <span className="wh-bad ar-table__text nm-num">{count(k.usage_30d.errors)} алдаатай</span>
                    )}
                  </td>
                  <td className="is-num uf-table__actions">
                    {(
                      [
                        ['edit', 'Засах'],
                        ['rotate', 'Солих'],
                        ['revoke', 'Цуцлах'],
                      ] as const
                    )
                      .filter(([what]) => what !== 'rotate' || k.status !== 'expired')
                      .map(([what, label]) => (
                        <button
                          key={what}
                          type="button"
                          className={`nm-btn nm-btn--ghost nm-btn--sm${what === 'revoke' ? ' uf-table__del' : ''}`}
                          aria-label={`${label}: ${k.name}`}
                          onClick={() => {
                            show({ what, key: k });
                          }}
                        >
                          {label}
                        </button>
                      ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {open?.what === 'edit' && (
        <EditDialog
          apiKey={open.key}
          onClose={close}
          onError={handle}
          onCreated={(made) => {
            void refresh();
            setOpen({ what: 'secret', made });
          }}
          onSaved={(k) => {
            close();
            setNotice(`«${k.name}» түлхүүрийг хадгаллаа`);
          }}
        />
      )}
      {open?.what === 'usage' && <UsageDialog apiKey={open.key} onClose={close} onError={handle} />}
      {open?.what === 'rotate' && (
        <RotateDialog
          apiKey={open.key}
          onClose={close}
          onError={handle}
          onDone={(made) => {
            void refresh();
            setOpen({ what: 'secret', made });
          }}
        />
      )}
      {open?.what === 'secret' && (
        <Dialog key={open.made.key} title={`«${open.made.api_key.name}» — API түлхүүр`} onClose={close}>
          <div className="nm-dialog__body uf-dialog__fields">
            <p>Түлхүүрийг одоо хуулж, системдээ хадгална уу. Дахин харуулахгүй.</p>
            <SecretBox value={open.made.key} />
            <p className="nm-muted">
              Хүсэлт бүрийн <code>X-API-Key</code> толгойд өгнө.
              {open.made.api_key.scopes.includes('states:read') && (
                <>
                  {' '}
                  Бүх машины сүүлийн байршлыг <code>GET /v1/states</code> нэг хүсэлтээр буцаана.
                </>
              )}
              {open.made.api_key.scopes.includes('orders:write') && (
                <>
                  {' '}
                  Захиалгуудаа <code>POST /v1/orders/batch</code> руу илгээнэ: <code>external_id</code> нь ижил бол
                  шинэчилж, давхардуулахгүй.
                </>
              )}
            </p>
          </div>
          <div className="nm-dialog__footer">
            <button type="button" className="nm-btn nm-btn--primary" onClick={close}>
              Хадгалсан, хаах
            </button>
          </div>
        </Dialog>
      )}
      {open?.what === 'revoke' && (
        <Confirm
          title={`«${open.key.name}» түлхүүрийг цуцлах уу?`}
          text="Энэ түлхүүрийг ашигладаг систем шууд холбогдохоо болино. Буцаах боломжгүй. Илгээсэн захиалгууд хэвээр үлдэнэ."
          action="Түлхүүрийг цуцлах"
          run={() => revokeApiKey(open.key.id)}
          onDone={() => {
            close();
            setNotice(`«${open.key.name}» түлхүүрийг цуцаллаа`);
          }}
          onClose={close}
          onError={handle}
        />
      )}
    </section>
  );
}

function limitsText(k: ApiKey): string {
  const groups =
    k.groups === null
      ? 'Бүх машин'
      : k.groups.length === 0
        ? 'Бүлэг нь устсан тул машин харахгүй'
        : `Бүлэг: ${k.groups.map((g) => g.name).join(', ')}`;
  return k.allowed_ips.length === 0 ? groups : `${groups} · IP: ${k.allowed_ips.join(', ')}`;
}

function KeyStatus({ k, now }: { k: ApiKey; now: Date }) {
  const used = k.last_used_at ? `Сүүлд ${whenText(k.last_used_at, now)}` : 'Ашиглаж эхлээгүй';
  return (
    <>
      {k.status === 'active' && 'Идэвхтэй'}
      {k.status === 'expired' && <span className="wh-bad">Хугацаа дууссан. Засаж сунгана</span>}
      {k.status === 'idle' && <span className="wh-bad">90 хоног ашиглаагүй тул зогссон. Солиод дахин ашиглана</span>}
      <span className="nm-muted ar-table__text nm-num ak-nowrap">{used}</span>
      {k.last_used_ip && <span className="nm-muted ar-table__text nm-num">{k.last_used_ip}</span>}
      {k.status === 'active' && k.expires_at && (
        <span className="nm-muted ar-table__text nm-num">{whenText(k.expires_at, now)} хүртэл хүчинтэй</span>
      )}
      {k.previous_expires_at && (
        <span className="nm-muted ar-table__text nm-num">
          Хуучин түлхүүр {whenText(k.previous_expires_at, now)} хүртэл ажиллана
        </span>
      )}
    </>
  );
}

function EditDialog({
  apiKey,
  onClose,
  onCreated,
  onSaved,
  onError,
}: {
  apiKey: ApiKey | null;
  onClose: () => void;
  onCreated: (made: Made) => void;
  onSaved: (k: ApiKey) => void;
  onError: (err: unknown) => string;
}) {
  const [name, setName] = useState(apiKey?.name ?? '');
  const [scopes, setScopes] = useState<readonly string[]>(apiKey?.scopes ?? []);
  const [all, setAll] = useState(apiKey === null || apiKey.groups === null);
  const [groupIds, setGroupIds] = useState<string[]>(() => apiKey?.groups?.map((g) => g.id) ?? []);
  const [ips, setIps] = useState(apiKey?.allowed_ips.join('\n') ?? '');
  const [expiry, setExpiry] = useState<Expiry>(apiKey ? 'keep' : '365');
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (all || groups) return;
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
  }, [all, groups, onError]);
  const options = useMemo(
    () =>
      groups &&
      buildTree(groups).map((n) => ({
        id: n.group.id,
        name: n.group.name,
        note: `${String(n.group.unit_count)} машин`,
        depth: n.depth,
      })),
    [groups],
  );

  const submit = async () => {
    const list = parseIps(ips);
    if (scopes.length === 0) {
      setError('Дор хаяж нэг эрх сонгоно уу');
      return;
    }
    if (!all && groupIds.length === 0) {
      setError('Дор хаяж нэг бүлэг сонгоно уу');
      return;
    }
    if (list.length > MAX_IPS) {
      setError(`IP хаяг ${String(MAX_IPS)}-оос олон байж болохгүй`);
      return;
    }
    setBusy(true);
    setError(null);
    const until = expiresAt(expiry, new Date());
    const input = {
      name: name.trim(),
      scopes: SCOPES.filter((s) => scopes.includes(s)),
      group_ids: all ? null : groupIds,
      allowed_ips: list,
      ...(until === undefined ? {} : { expires_at: until }),
    };
    try {
      if (apiKey) onSaved(await updateApiKey(apiKey.id, input));
      else onCreated(await createApiKey(input));
    } catch (err) {
      setError(onError(err));
      setBusy(false);
    }
  };

  return (
    <Dialog title={apiKey ? 'API түлхүүр засах' : 'API түлхүүр үүсгэх'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="nm-dialog__body uf-dialog__fields ak-form">
          <Field label="Нэр" hint="Аль систем ашиглахыг бичнэ. Түүхэнд энэ нэрээр харагдана">
            {(id) => (
              <input
                id={id}
                className="nm-input"
                maxLength={100}
                required
                placeholder="ERP систем"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            )}
          </Field>
          <fieldset className="ak-set">
            <legend className="nm-field__label">Эрх</legend>
            <p className="nm-muted ak-note">Системд хэрэгтэйг нь л сонгоно уу</p>
            {SCOPE_GROUPS.map((g) => (
              <div key={g.title} role="group" aria-label={g.title} className="ak-scopes">
                <span className="ak-scopes__title">{g.title}</span>
                {g.scopes.map((s) => (
                  <label key={s} className="wh-check">
                    <input
                      type="checkbox"
                      className="nm-check"
                      checked={scopes.includes(s)}
                      onChange={(e) => {
                        setScopes(e.target.checked ? [...scopes, s] : scopes.filter((x) => x !== s));
                      }}
                    />
                    {SCOPE_LABEL[s]}
                  </label>
                ))}
              </div>
            ))}
          </fieldset>
          <fieldset className="ak-set">
            <legend className="nm-field__label">Аль машин</legend>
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
                  {v ? 'Бүх машин' : 'Сонгосон бүлэг'}
                </button>
              ))}
            </div>
            {!all && (
              <PickList
                label="Бүлэг"
                hint="Дэд бүлгийн машин ч орно. Геозон, машинд оноогоогүй захиалга үргэлж харагдана"
                options={options}
                value={groupIds}
                max={MAX_GROUPS}
                empty="Бүлэг үүсгээгүй байна"
                onChange={setGroupIds}
              />
            )}
          </fieldset>
          <Field label="Хүчинтэй хугацаа" hint="90 хоног огт ашиглаагүй түлхүүр өөрөө зогсоно">
            {(id) => (
              <select
                id={id}
                className="nm-select"
                value={expiry}
                onChange={(e) => {
                  setExpiry(e.target.value as Expiry);
                }}
              >
                {apiKey && (
                  <option value="keep">
                    Хэвээр ({apiKey.expires_at ? whenText(apiKey.expires_at, new Date()) : 'хугацаагүй'})
                  </option>
                )}
                {(['90', '365', 'never'] as const).map((e) => (
                  <option key={e} value={e}>
                    {apiKey && e !== 'never' ? `Өнөөдрөөс ${EXPIRY_LABEL[e]}` : EXPIRY_LABEL[e]}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field
            label="Зөвшөөрөх IP хаяг"
            optional
            hint="Мөр бүрд нэг хаяг эсвэл сүлжээ. Хоосон бол хаанаас ч холбогдоно"
          >
            {(id) => (
              <textarea
                id={id}
                className="nm-input ak-ips"
                rows={3}
                spellCheck={false}
                placeholder={'203.0.113.7\n198.51.100.0/24'}
                value={ips}
                onChange={(e) => {
                  setIps(e.target.value);
                }}
              />
            )}
          </Field>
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
            {busy ? 'Хадгалж байна…' : apiKey ? 'Хадгалах' : 'Үүсгэх'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function RotateDialog({
  apiKey,
  onClose,
  onDone,
  onError,
}: {
  apiKey: ApiKey;
  onClose: () => void;
  onDone: (made: Made) => void;
  onError: (err: unknown) => string;
}) {
  const [keep, setKeep] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog title={`«${apiKey.name}» түлхүүрийг солих уу?`} onClose={onClose}>
      <div className="nm-dialog__body uf-dialog__fields">
        <p className="nm-muted">Шинэ түлхүүр гарна. Эрх, хязгаар, хугацаа нь хэвээр.</p>
        <label className="wh-check">
          <input
            type="checkbox"
            className="nm-check"
            checked={keep}
            onChange={(e) => {
              setKeep(e.target.checked);
            }}
          />
          Хуучин түлхүүрийг 7 хоног зэрэг ажиллуулах
        </label>
        <p className="nm-muted">
          {keep
            ? 'Системдээ шинэ түлхүүрийг оруулж амжтал холболт тасрахгүй.'
            : 'Хуучин түлхүүр шууд хүчингүй болно. Түлхүүр алдагдсан бол ингэж солино.'}
        </p>
        {keep && apiKey.previous_expires_at && (
          <p className="nm-muted">Өмнө нь сольсон түлхүүр одоо ч ажиллаж байгаа. Дахин солиход тэр нь шууд зогсоно.</p>
        )}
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
        <button
          type="button"
          className="nm-btn nm-btn--primary"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            rotateApiKey(apiKey.id, keep).then(onDone, (err: unknown) => {
              setError(onError(err));
              setBusy(false);
            });
          }}
        >
          Солих
        </button>
      </div>
    </Dialog>
  );
}
