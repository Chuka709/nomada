'use client';

// Нэг машин, захиалгын холбоос: шинээр үүсгэх, хуулах, идэвхтэйг нь цуцлах.
import { t } from '@/i18n/t';
import { useCallback, useEffect, useState } from 'react';
import { SecretBox } from '@/notifications/SecretBox';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { Dialog } from '@/ui/dialogs';
import { Field } from '@/ui/fields';
import { whenText } from '@/ui/when';
import { RevokeButton } from './RevokeButton';
import { createLink, HOURS, linkUrl, listLinks, type ShareLink, STATE_LABEL, type Target } from './share-api';

export default function ShareDialog({
  target,
  title: initial,
  onClose,
}: {
  target: Target;
  title: string;
  onClose: () => void;
}) {
  const { block, handle } = useSettingsErrors();
  const [title, setTitle] = useState(initial);
  const [hours, setHours] = useState(24);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<{ url: string; title: string; until: string } | null>(null);
  const [links, setLinks] = useState<{ rows: ShareLink[]; at: Date } | null>(null);
  const [key, id] =
    'unit_id' in target ? (['unit_id', target.unit_id] as const) : (['order_id', target.order_id] as const);
  const refresh = useCallback(
    () =>
      listLinks({ [key]: id }).then(
        (p) => {
          setLinks({ rows: p.data, at: new Date() });
        },
        (err: unknown) => {
          setError(handle(err));
        },
      ),
    [key, id, handle],
  );
  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (block)
    return (
      <Dialog title={t('Байршил хуваалцах')} onClose={onClose}>
        <div className="nm-dialog__body">
          <TenantBlockedNotice block={block} />
        </div>
      </Dialog>
    );
  if (made)
    return (
      <Dialog key="made" title={t('Холбоос бэлэн')} onClose={onClose}>
        <div className="nm-dialog__body uf-dialog__fields">
          <p>{t('Хүлээн авагчдаа илгээнэ үү. Холбоостой хүн бүр {0} хүртэл байршлыг харна.', made.until)}</p>
          <SecretBox value={made.url} />
          <p className="nm-muted">{t('Одоо хуулж аваарай: цонхыг хаасны дараа дахин харуулахгүй.')}</p>
        </div>
        <div className="nm-dialog__footer">
          {typeof navigator.share === 'function' && (
            <button
              type="button"
              className="nm-btn nm-btn--secondary"
              onClick={() => {
                // Хэрэглэгч цонхыг нь хаавал ч алдаа шиддэг.
                navigator.share({ title: made.title, url: made.url }).catch(() => undefined);
              }}
            >
              {t('Илгээх#холбоос')}
            </button>
          )}
          <button type="button" className="nm-btn nm-btn--primary" onClick={onClose}>
            {t('Болсон')}
          </button>
        </div>
      </Dialog>
    );
  return (
    <Dialog title={t('Байршил хуваалцах')} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          createLink({ ...target, title: title.trim(), hours }).then(
            (l) => {
              setMade({
                url: linkUrl(window.location.origin, l.token),
                title: l.title,
                until: whenText(l.expires_at, new Date()),
              });
            },
            (err: unknown) => {
              setError(handle(err));
              setBusy(false);
            },
          );
        }}
      >
        <div className="nm-dialog__body uf-dialog__fields">
          <p className="nm-muted">
            {key === 'unit_id'
              ? t(
                  'Холбоостой хүн нэвтрэхгүйгээр зөвхөн энэ машины одоогийн байршлыг харна. Машины нэр, дугаар, жолооч, явсан зам харагдахгүй.',
                )
              : t(
                  'Холбоостой хүн нэвтрэхгүйгээр хүргэлтийн явцыг харна. Байршил зөвхөн машин замд гарснаас хүргэх хүртэл харагдана.',
                )}
          </p>
          <Field label={t('Хүлээн авагчид харагдах нэр')}>
            {(fid) => (
              <input
                id={fid}
                className="nm-input"
                required
                maxLength={100}
                value={title}
                placeholder={t('Жишээ: Дархан руу явсан ачаа')}
                onChange={(e) => {
                  setTitle(e.target.value);
                }}
              />
            )}
          </Field>
          <fieldset className="shr-hours">
            <legend className="nm-field__label">{t('Хүчинтэй хугацаа')}</legend>
            <div className="nm-segmented">
              {HOURS.map(([h, label]) => (
                <button
                  key={h}
                  type="button"
                  aria-pressed={h === hours}
                  onClick={() => {
                    setHours(h);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </fieldset>
          {error && (
            <p className="uf-dialog__error" role="alert">
              {error}
            </p>
          )}
          {links !== null && links.rows.length > 0 && (
            <section className="shr-list">
              <h3>{t('Идэвхтэй холбоос')}</h3>
              <ul>
                {links.rows.map((l) => (
                  <li key={l.id}>
                    <div>
                      <span className="nm-strong">{l.title}</span>
                      <span className="nm-muted">
                        {l.state === 'paused' ? STATE_LABEL.paused : t('{0} хүртэл', whenText(l.expires_at, links.at))}
                        {' · '}
                        {l.opened_at ? t('нээсэн: {0}', whenText(l.opened_at, links.at)) : t('нээгээгүй')}
                      </span>
                    </div>
                    <RevokeButton
                      link={l}
                      onDone={() => void refresh()}
                      onError={(err) => {
                        setError(handle(err));
                      }}
                    />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        <div className="nm-dialog__footer">
          <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
            {t('Болих')}
          </button>
          <button type="submit" className="nm-btn nm-btn--primary" disabled={busy || title.trim() === ''}>
            {t('Холбоос үүсгэх')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
