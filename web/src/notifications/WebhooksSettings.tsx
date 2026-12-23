'use client';

// Тохиргоо → Webhook: анхааруулга, захиалгын мэдээг ERP зэрэг гадны систем рүү илгээх, хүргэлтийн бүртгэл, дахин илгээх (docs/16).
import { useCallback, useEffect, useState } from 'react';
import { whenText } from '@/alerts/alert-list';
import { SEVERITY_LABEL } from '@/alerts/rule-form';
import type { Severity } from '@/alerts/rules-api';
import { GeofencesError } from '@/geofences/geofence-api';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { Confirm, Dialog } from '@/ui/dialogs';
import { Field } from '@/ui/fields';
import { deliveryText, EVENT_LABEL, WEBHOOK_EVENT_LABEL } from './delivery-text';
import {
  createWebhook,
  type Delivery,
  deleteWebhook,
  listDeliveries,
  listWebhooks,
  retryDelivery,
  rotateSecret,
  testWebhook,
  updateWebhook,
  type Webhook,
  WEBHOOK_EVENTS,
  type WebhookInput,
} from './notifications-api';
import { STATUS_LABEL as ORDER_STATUS } from '@/orders/orders-api';
import { SecretBox } from './SecretBox';
import { useSettingsErrors } from './use-settings-errors';

const LOG_POLL_MS = 3_000;
const isAlert = (e: string): boolean => e.startsWith('alert.');
const ORDER_EVENT_SHORT: Record<string, string> = {
  'order.status_changed': 'төлөв',
  'order.arrived': 'очсон',
  'order.delivered': 'хүргэсэн',
};
const orderEventsText = (events: readonly string[]): string =>
  `Захиалга: ${events.flatMap((e) => ORDER_EVENT_SHORT[e] ?? []).join(', ')}`;
type Open =
  | { what: 'edit'; hook: Webhook | null }
  | { what: 'secret'; name: string; secret: string }
  | { what: 'rotate' | 'delete' | 'log'; hook: Webhook };

export default function WebhooksSettings() {
  const { block, handle } = useSettingsErrors();
  const [hooks, setHooks] = useState<Webhook[] | null>(null);
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; bad?: boolean } | null>(null);

  const refresh = useCallback(
    () =>
      listWebhooks().then(
        (list) => {
          setHooks(list);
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
    setNotice(null);
    setOpen(o);
  };
  const close = () => {
    setOpen(null);
    void refresh();
  };
  const toggle = async (h: Webhook) => {
    setBusy(true);
    try {
      await updateWebhook(h.id, { enabled: !h.enabled });
      setNotice({ text: `«${h.name}» webhook-ийг ${h.enabled ? 'унтраалаа' : 'асаалаа'}` });
    } catch (err) {
      setNotice({ text: handle(err), bad: true });
    }
    await refresh();
    setBusy(false);
  };
  const now = new Date();

  return (
    <section className="settings-main" aria-labelledby="wh-title">
      <header className="settings-main__head">
        <div>
          <h1 id="wh-title">Webhook</h1>
          <p className="nm-muted">
            Анхааруулга гарах, захиалгын төлөв өөрчлөгдөх бүрд ERP, TMS систем рүү тань автоматаар мэдээлнэ. Бүх машиных
            илгээгдэнэ.
          </p>
        </div>
        {hooks !== null && !block && (
          <button
            type="button"
            className="nm-btn nm-btn--primary nm-btn--sm"
            onClick={() => {
              show({ what: 'edit', hook: null });
            }}
          >
            Webhook нэмэх
          </button>
        )}
      </header>
      <p className={`settings-main__notice${notice?.bad ? ' is-bad' : ''}`} role="status" aria-live="polite">
        {notice?.text}
      </p>
      {block && <TenantBlockedNotice block={block} />}
      {!block && hooks === null && failed === null && <p className="nm-muted">Ачаалж байна…</p>}
      {!block && hooks === null && failed !== null && (
        <div className="nm-empty" role="alert">
          <p>{failed.forbidden ? 'Webhook-ийг байгууллагын эзэн тохируулна' : failed.text}</p>
          {!failed.forbidden && (
            <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" onClick={() => void refresh()}>
              Дахин оролдох
            </button>
          )}
        </div>
      )}
      {!block && hooks?.length === 0 && (
        <div className="nm-empty">
          <p className="nm-strong">Webhook алга</p>
          <p className="nm-muted">Хүлээн авах системийнхээ https хаягийг нэмээд, туршилтын мэдээ илгээж шалгаарай.</p>
        </div>
      )}
      {!block && hooks !== null && hooks.length > 0 && (
        <div className="ar-scroll">
          <table className="nm-table uf-table ar-table">
            <thead>
              <tr>
                <th>Хүлээн авагч</th>
                <th>Юуг илгээх</th>
                <th>Төлөв</th>
                <th>
                  <span className="nm-sr">Үйлдэл</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {hooks.map((h) => (
                <tr key={h.id} className={h.enabled ? undefined : 'is-off'}>
                  <td>
                    <span className="nm-strong">{h.name}</span>
                    <span className="nm-muted ar-table__text wh-url">{h.url}</span>
                    {h.auto_disabled_at ? (
                      <span className="wh-bad">
                        3 хоног хариу өгөөгүй тул {whenText(h.auto_disabled_at, now)}-д автоматаар унтраасан
                      </span>
                    ) : (
                      h.enabled &&
                      h.failing_since && (
                        <span className="wh-bad">{whenText(h.failing_since, now)}-оос хойш хариу өгөхгүй байна</span>
                      )
                    )}
                  </td>
                  <td>
                    {h.events.some(isAlert) && (
                      <>
                        Анхааруулга{' '}
                        <span className={`ar-sev is-${h.min_severity}`}>
                          {SEVERITY_LABEL[h.min_severity]}
                          {h.min_severity === 'critical' ? '' : ' ба дээш'}
                        </span>
                      </>
                    )}
                    {h.events.some((e) => !isAlert(e)) && (
                      <span className="ar-table__text">{orderEventsText(h.events)}</span>
                    )}
                  </td>
                  <td>
                    <button
                      type="button"
                      role="switch"
                      className="ar-switch"
                      aria-checked={h.enabled}
                      aria-label={`«${h.name}» webhook`}
                      disabled={busy}
                      onClick={() => void toggle(h)}
                    >
                      <span aria-hidden="true" />
                      {h.enabled ? 'Асаалттай' : 'Унтраалттай'}
                    </button>
                  </td>
                  <td className="is-num uf-table__actions">
                    {(
                      [
                        ['log', 'Бүртгэл'],
                        ['edit', 'Засах'],
                        ['rotate', 'Түлхүүр солих'],
                        ['delete', 'Устгах'],
                      ] as const
                    ).map(([what, label]) => (
                      <button
                        key={what}
                        type="button"
                        className={`nm-btn nm-btn--ghost nm-btn--sm${what === 'delete' ? ' uf-table__del' : ''}`}
                        onClick={() => {
                          show({ what, hook: h });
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
          hook={open.hook}
          onClose={close}
          onError={handle}
          onSaved={(h, secret) => {
            void refresh();
            if (secret === null) {
              setOpen(null);
              setNotice({ text: `«${h.name}» webhook-ийг хадгаллаа` });
            } else setOpen({ what: 'secret', name: h.name, secret });
          }}
        />
      )}
      {open?.what === 'secret' && (
        <SecretDialog key={open.secret} name={open.name} secret={open.secret} onClose={close} />
      )}
      {open?.what === 'rotate' && (
        <Confirm
          title={`«${open.hook.name}» түлхүүрийг солих уу?`}
          text="Хуучин түлхүүр шууд хүчингүй болно. Хүлээн авах системдээ шинэ түлхүүрийг оруулах хүртэл гарын үсгийн шалгалт амжилтгүй болно."
          action="Солих"
          run={() => rotateSecret(open.hook.id)}
          onDone={(secret) => {
            setOpen({ what: 'secret', name: open.hook.name, secret });
          }}
          onClose={close}
          onError={handle}
        />
      )}
      {open?.what === 'delete' && (
        <Confirm
          title={`«${open.hook.name}» webhook-ийг устгах уу?`}
          text="Хүргэлтийн бүртгэл хамт устаж, дахин илгээхгүй. Буцаах боломжгүй."
          action="Устгах"
          run={() => deleteWebhook(open.hook.id)}
          onDone={() => {
            close();
            setNotice({ text: `«${open.hook.name}» webhook-ийг устгалаа` });
          }}
          onClose={close}
          onError={handle}
        />
      )}
      {open?.what === 'log' && <LogDialog hook={open.hook} onClose={close} onError={handle} />}
    </section>
  );
}

function EditDialog({
  hook,
  onClose,
  onSaved,
  onError,
}: {
  hook: Webhook | null;
  onClose: () => void;
  onSaved: (h: Webhook, secret: string | null) => void;
  onError: (err: unknown) => string;
}) {
  const [draft, setDraft] = useState<WebhookInput>(
    hook
      ? {
          name: hook.name,
          url: hook.url,
          min_severity: hook.min_severity,
          include_location: hook.include_location,
          events: hook.events,
        }
      : {
          name: '',
          url: 'https://',
          min_severity: 'info',
          include_location: false,
          events: ['alert.triggered', 'alert.resolved'],
        },
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (draft.events.length === 0) {
      setError('Дор хаяж нэг үйл явдал сонгоно уу');
      return;
    }
    setBusy(true);
    setError(null);
    const input = { ...draft, name: draft.name.trim(), url: draft.url.trim() };
    try {
      if (hook) onSaved(await updateWebhook(hook.id, input), null);
      else {
        const made = await createWebhook(input);
        onSaved(made.webhook, made.secret);
      }
    } catch (err) {
      setError(onError(err));
      setBusy(false);
    }
  };
  return (
    <Dialog title={hook ? 'Webhook засах' : 'Webhook нэмэх'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="nm-dialog__body uf-dialog__fields ak-form">
          <Field label="Нэр">
            {(id) => (
              <input
                id={id}
                className="nm-input"
                maxLength={100}
                required
                placeholder="ERP систем"
                value={draft.name}
                onChange={(e) => {
                  setDraft({ ...draft, name: e.target.value });
                }}
              />
            )}
          </Field>
          <Field label="Хаяг (URL)" hint="Интернэтээс хандах боломжтой https хаяг">
            {(id) => (
              <input
                id={id}
                type="url"
                className="nm-input"
                maxLength={2000}
                required
                value={draft.url}
                onChange={(e) => {
                  setDraft({ ...draft, url: e.target.value });
                }}
              />
            )}
          </Field>
          <fieldset className="ak-set">
            <legend className="nm-field__label">Юуг илгээх</legend>
            {WEBHOOK_EVENTS.map((e) => (
              <label key={e} className="wh-check">
                <input
                  type="checkbox"
                  className="nm-check"
                  checked={draft.events.includes(e)}
                  onChange={(ev) => {
                    setDraft({
                      ...draft,
                      events: WEBHOOK_EVENTS.filter((x) => (x === e ? ev.target.checked : draft.events.includes(x))),
                    });
                  }}
                />
                {WEBHOOK_EVENT_LABEL[e]}
              </label>
            ))}
            <span className="nm-field__hint">
              Захиалгын мэдээнд харилцагчийн нэр, утас, хаяг орохгүй: захиалгын дугаар, кодоор нь тааруулна
            </span>
          </fieldset>
          {draft.events.some(isAlert) && (
            <>
              <Field label="Анхааруулгын хамгийн бага түвшин">
                {(id) => (
                  <select
                    id={id}
                    className="nm-select"
                    value={draft.min_severity}
                    onChange={(e) => {
                      setDraft({ ...draft, min_severity: e.target.value as Severity });
                    }}
                  >
                    {(Object.keys(SEVERITY_LABEL) as Severity[]).map((s) => (
                      <option key={s} value={s}>
                        {SEVERITY_LABEL[s]}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <label className="wh-check">
                <input
                  type="checkbox"
                  className="nm-check"
                  checked={draft.include_location}
                  onChange={(e) => {
                    setDraft({ ...draft, include_location: e.target.checked });
                  }}
                />
                Анхааруулга эхэлсэн байршлыг хамт илгээх
              </label>
            </>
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
          <button type="submit" className="nm-btn nm-btn--primary" disabled={busy}>
            {busy ? 'Хадгалж байна…' : 'Хадгалах'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function SecretDialog({ name, secret, onClose }: { name: string; secret: string; onClose: () => void }) {
  return (
    <Dialog title={`«${name}» — нууц түлхүүр`} onClose={onClose}>
      <div className="nm-dialog__body uf-dialog__fields">
        <p>Түлхүүрийг одоо хуулж, хүлээн авах системдээ хадгална уу. Дахин харуулахгүй.</p>
        <SecretBox value={secret} />
        <p className="nm-muted">
          Мессеж бүрийн <code>X-Signature: t=…,v1=…</code> толгойг шалгана: <code>v1</code> нь{' '}
          <code>t + &quot;.&quot; + биет</code> мөрийн HMAC-SHA256 (энэ түлхүүрээр, hex).
        </p>
      </div>
      <div className="nm-dialog__footer">
        <button type="button" className="nm-btn nm-btn--primary" onClick={onClose}>
          Хадгалсан, хаах
        </button>
      </div>
    </Dialog>
  );
}

function LogDialog({
  hook,
  onClose,
  onError,
}: {
  hook: Webhook;
  onClose: () => void;
  onError: (err: unknown) => string;
}) {
  const [rows, setRows] = useState<Delivery[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(
    () =>
      listDeliveries(hook.id).then(setRows, (err: unknown) => {
        setError(onError(err));
      }),
    [hook.id, onError],
  );
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, LOG_POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [refresh]);
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
      await refresh();
    } catch (err) {
      setError(onError(err));
    }
    setBusy(false);
  };
  const now = new Date();
  return (
    <Dialog title={`«${hook.name}» — хүргэлтийн бүртгэл`} wide onClose={onClose}>
      <div className="nm-dialog__body">
        {error && (
          <p className="uf-dialog__error" role="alert">
            {error}
          </p>
        )}
        {rows === null && error === null && <p className="nm-muted">Ачаалж байна…</p>}
        {rows?.length === 0 && (
          <p className="nm-muted">Одоогоор юу ч илгээгээгүй. «Туршилт илгээх» дарж холболтоо шалгаарай.</p>
        )}
        {rows !== null && rows.length > 0 && (
          <div className="ar-scroll">
            <table className="nm-table uf-table">
              <thead>
                <tr>
                  <th>Цаг</th>
                  <th>Үйл явдал</th>
                  <th>Үр дүн</th>
                  <th>
                    <span className="nm-sr">Үйлдэл</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((d) => (
                  <tr key={d.id}>
                    <td className="nm-num">{whenText(d.created_at, now)}</td>
                    <td>
                      {EVENT_LABEL[d.event] ?? d.event}
                      {d.alert && (
                        <span className="nm-muted ar-table__text">
                          {d.alert.rule_name} · {d.alert.unit_name}
                        </span>
                      )}
                      {d.order && (
                        <span className="nm-muted ar-table__text">
                          {[
                            `№${String(d.order.number)}`,
                            d.order.external_id,
                            d.event === 'order_status_changed'
                              ? (ORDER_STATUS as Record<string, string>)[d.order.status]
                              : null,
                            d.order.unit_name,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      )}
                    </td>
                    <td>
                      <span className={`nt-status is-${d.status}`}>{deliveryText(d)}</span>
                      <span className="nm-muted ar-table__text nm-num">
                        {[
                          d.status === 'sent' && d.response_code !== null ? `HTTP ${String(d.response_code)}` : '',
                          d.duration_ms !== null ? `${String(d.duration_ms)} мс` : '',
                          d.attempts > 1 ? `${String(d.attempts)} оролдлого` : '',
                          d.attempts > 0 && d.next_attempt_at ? `дараагийнх ${whenText(d.next_attempt_at, now)}` : '',
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </td>
                    <td className="is-num uf-table__actions">
                      {hook.enabled && d.event !== 'test' && (d.status === 'sent' || d.status === 'failed') && (
                        <button
                          type="button"
                          className="nm-btn nm-btn--ghost nm-btn--sm"
                          disabled={busy}
                          onClick={() => void run(() => retryDelivery(hook.id, d.id))}
                        >
                          Дахин илгээх
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div className="nm-dialog__footer">
        <button
          type="button"
          className="nm-btn nm-btn--secondary"
          disabled={busy}
          onClick={() => void run(() => testWebhook(hook.id))}
        >
          Туршилт илгээх
        </button>
        <button type="button" className="nm-btn nm-btn--primary" onClick={onClose}>
          Хаах
        </button>
      </div>
    </Dialog>
  );
}
