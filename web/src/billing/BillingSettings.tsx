'use client';

// Тохиргоо → Модуль, үнэ: юу асаалттай, энэ сард хэд болох, асаах/цуцлах хүсэлт (M09, ADR-0024).
import { t } from '@/i18n/t';
import { useCallback, useEffect, useState } from 'react';
import { GeofencesError } from '@/geofences/geofence-api';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { Dialog } from '@/ui/dialogs';
import { Field } from '@/ui/fields';
import { myPermissions } from '@/users/users-api';
import { type BillingItem, getBilling, type Overview, requestModule, withdrawRequest } from './billing-api';
import { ITEM_ABOUT, ITEM_LABEL, lastDay, money, monthly, monthName, priceText } from './module-text';

/** Асаах, цуцлах сонголт: цуцлагдсан ч хугацаа нь дуусаагүйг буцааж болно. */
const nextAction = (i: BillingItem): 'enable' | 'cancel' => (i.enabled && !i.ends_on ? 'cancel' : 'enable');

export default function BillingSettings() {
  const { block, handle } = useSettingsErrors();
  const [data, setData] = useState<Overview | null>(null);
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const [canRequest, setCanRequest] = useState(false);
  const [open, setOpen] = useState<BillingItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');

  const refresh = useCallback(
    () =>
      getBilling().then(
        (o) => {
          setData(o);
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
    // Эрх мэдэгдээгүй бол товчгүй: хүсэлтийг API ч шалгана.
    myPermissions().then(
      (p) => {
        setCanRequest(p.includes('users.manage') && p.includes('billing.manage'));
      },
      () => undefined,
    );
  }, [refresh]);

  const withdraw = (id: string) => {
    setBusy(true);
    setNotice('');
    setProblem('');
    withdrawRequest(id)
      .then(
        (o) => {
          setData(o);
          setNotice(t('Хүсэлтийг буцаалаа'));
        },
        (err: unknown) => {
          setProblem(handle(err));
          void refresh();
        },
      )
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <section className="settings-main" aria-labelledby="bl-title">
      <header className="settings-main__head">
        <div>
          <h1 id="bl-title">{t('Модуль, үнэ')}</h1>
          <p className="nm-muted">
            {t(
              'Бүртгэлтэй машин, асаалттай модуль бүр сард бүтнээр бодогдоно. Үнэд НӨАТ ороогүй.{0}',
              data && !canRequest && t(' Модулийг байгууллагын эзэн асааж, цуцлах хүсэлт илгээнэ.'),
            )}
          </p>
        </div>
      </header>
      <p className="settings-main__notice" role="status" aria-live="polite">
        {notice}
      </p>
      {problem && (
        <p className="nm-field__error" role="alert">
          {problem}
        </p>
      )}
      {block && <TenantBlockedNotice block={block} />}
      {!block && data === null && failed === null && <p className="nm-muted">{t('Ачаалж байна…')}</p>}
      {!block && failed !== null && data === null && (
        <div className="nm-empty" role="alert">
          <p>{failed.forbidden ? t('Үнэ, төлбөрийг байгууллагын эзэн, санхүү харна') : failed.text}</p>
          {!failed.forbidden && (
            <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" onClick={() => void refresh()}>
              {t('Дахин оролдох')}
            </button>
          )}
        </div>
      )}
      {!block && data && (
        <>
          <dl className="bl-sum">
            <div>
              <dt>{monthName(data.month)}</dt>
              <dd>{data.total === null ? t('Үнэ бүрэн тогтоогоогүй') : money(data.total)}</dd>
            </div>
            <div>
              <dt>{t('Машин#олон')}</dt>
              <dd>{data.units}</dd>
            </div>
          </dl>
          <div className="ar-scroll">
            <table className="nm-table uf-table bl-table">
              <thead>
                <tr>
                  <th>{t('Үйлчилгээ')}</th>
                  <th>{t('Сарын үнэ')}</th>
                  <th className="is-num">{t('Энэ сард')}</th>
                  <th>{t('Төлөв')}</th>
                  <th>
                    <span className="nm-sr">{t('Үйлдэл')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((i) => (
                  <tr key={i.item}>
                    <td>
                      <span className="nm-strong">{ITEM_LABEL[i.item]}</span>
                      <span className="nm-muted">{ITEM_ABOUT[i.item]}</span>
                    </td>
                    <td className="nm-num">
                      <span className={i.price ? undefined : 'nm-muted'}>{priceText(i.price)}</span>
                      {i.next_price && (
                        <span className="nm-muted">
                          {t('{0}аас {1}', monthName(i.next_price.from), priceText(i.next_price))}
                        </span>
                      )}
                    </td>
                    <td className="is-num">
                      {i.quantity === 0 ? (
                        <span className="nm-muted">—</span>
                      ) : i.price ? (
                        money(i.quantity * i.price.amount)
                      ) : (
                        '?'
                      )}
                    </td>
                    <td>
                      <Status item={i} />
                    </td>
                    <td className="bl-act">
                      {canRequest &&
                        i.item !== 'unit' &&
                        (i.request ? (
                          <button
                            type="button"
                            className="nm-btn nm-btn--ghost nm-btn--sm"
                            aria-label={t('Хүсэлт буцаах: {0}', ITEM_LABEL[i.item])}
                            disabled={busy}
                            onClick={() => {
                              if (i.request) withdraw(i.request.id);
                            }}
                          >
                            {t('Хүсэлт буцаах')}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className={`nm-btn nm-btn--sm nm-btn--${nextAction(i) === 'enable' ? 'secondary' : 'ghost'}`}
                            aria-label={`${nextAction(i) === 'enable' ? t('Асаах#модуль') : t('Цуцлах#модуль')}: ${ITEM_LABEL[i.item]}`}
                            disabled={nextAction(i) === 'enable' && !i.price}
                            title={nextAction(i) === 'enable' && !i.price ? t('Үнэ тогтоогоогүй байна') : undefined}
                            onClick={() => {
                              setNotice('');
                              setProblem('');
                              setOpen(i);
                            }}
                          >
                            {nextAction(i) === 'enable' ? t('Асаах#модуль') : t('Цуцлах#модуль')}
                          </button>
                        ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {open && data && (
        <RequestDialog
          item={open}
          overview={data}
          onError={handle}
          onClose={() => {
            setOpen(null);
          }}
          onDone={(o) => {
            setOpen(null);
            setData(o);
            setNotice(t('Хүсэлт илгээлээ. Nomada баталсны дараа өөрчлөгдөнө'));
          }}
        />
      )}
    </section>
  );
}

function Status({ item: i }: { item: BillingItem }) {
  if (i.item === 'unit') return <span className="nm-muted">{t('Үндсэн#үйлчилгээ')}</span>;
  return (
    <>
      <span>{!i.enabled ? t('Унтарсан') : i.ends_on ? t('{0} хүртэл', lastDay(i.ends_on)) : t('Асаалттай')}</span>
      {i.request && (
        <span className="nm-muted">
          {t('{0} хүсэлт хүлээгдэж байна', i.request.action === 'enable' ? t('Асаах#модуль') : t('Цуцлах#модуль'))}
        </span>
      )}
      {i.rejected && (
        <span className="nm-muted">{t('Хүсэлтээс татгалзсан{0}', i.rejected.note && `: ${i.rejected.note}`)}</span>
      )}
    </>
  );
}

function RequestDialog({
  item,
  overview,
  onError,
  onClose,
  onDone,
}: {
  item: BillingItem;
  overview: Overview;
  onError: (err: unknown) => string;
  onClose: () => void;
  onDone: (o: Overview) => void;
}) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mod = item.item;
  if (mod === 'unit') return null;
  const action = nextAction(item);
  const p = item.price;
  return (
    <Dialog title={`${ITEM_LABEL[mod]}: ${action === 'enable' ? t('асаах') : t('цуцлах')}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (action === 'enable' && !p) return;
          setBusy(true);
          setError('');
          const extra = note.trim() ? { note: note.trim() } : {};
          requestModule(
            action === 'enable' && p
              ? { module: mod, action, price: { basis: p.basis, amount: p.amount }, ...extra }
              : { module: mod, action: 'cancel', ...extra },
          ).then(onDone, (err: unknown) => {
            setError(onError(err));
            setBusy(false);
          });
        }}
      >
        <div className="nm-dialog__body uf-dialog__fields">
          {action === 'enable' && p ? (
            <>
              <p className="bl-quote nm-num">
                {p.basis === 'unit' && t('{0} × {1} машин = ', money(p.amount), String(overview.units))}
                <strong>{t('Сард {0}', money(monthly(p, overview.units)))}</strong>
              </p>
              <p className="nm-muted">
                {item.enabled
                  ? t('Цуцлалтыг буцаана: дараа сараас төлбөр үргэлжилнэ.')
                  : t('Nomada хүсэлтийг баталмагц асна. Батлагдсан сар бүтнээр бодогдоно.')}
              </p>
            </>
          ) : (
            <p>
              {t(
                'Энэ сарын эцэс хүртэл ажиллаж, дараа сараас бодогдохгүй. Өгөгдөл устахгүй, дахин асаахад буцаж харагдана.',
              )}
            </p>
          )}
          <Field label={t('Тэмдэглэл')} optional>
            {(id) => (
              <input
                id={id}
                className="nm-input"
                maxLength={1000}
                autoComplete="off"
                value={note}
                onChange={(e) => {
                  setNote(e.target.value);
                }}
              />
            )}
          </Field>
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
          <button
            type="submit"
            className={`nm-btn nm-btn--${action === 'enable' ? 'primary' : 'danger'}`}
            disabled={busy}
          >
            {action === 'enable' ? t('Асаах хүсэлт илгээх') : t('Цуцлах хүсэлт илгээх')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
