'use client';

// Тохиргоо → Миний мэдэгдэл: и-мэйл, Telegram, түвшин, чимээгүй цаг. Өөрчлөлт бүр шууд хадгалагдана.
import { rich } from '@/i18n/rich';
import { t } from '@/i18n/t';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Severity } from '@/alerts/rules-api';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { zoneLabel } from '@/ui/zone';
import { deliveryText } from './delivery-text';
import {
  createLink,
  getMine,
  type MyNotifications,
  removeLink,
  saveMine,
  type TelegramLink,
  testMine,
  type UserChannel,
} from './notifications-api';
import { Switch } from './Switch';
import { ThisComputer } from './ThisComputer';
import { useSettingsErrors } from './use-settings-errors';

const DEFAULT_QUIET = { from: '22:00', to: '07:00' };
const LINK_POLL_MS = 3_000;
const TEST_POLL_MS = 1_000;
const TEST_TRIES = 20;
const SEVERITY_HINT: Record<Severity, string> = {
  info: t('Бүх анхааруулга'),
  warning: t('Анхааруулга ба ноцтой'),
  critical: t('Зөвхөн ноцтой'),
};

export default function MyNotificationsSettings() {
  const { block, handle } = useSettingsErrors();
  const [mine, setMine] = useState<MyNotifications | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; bad?: boolean } | null>(null);
  const [link, setLink] = useState<TelegramLink | null>(null);
  const [copied, setCopied] = useState(false);
  const [testing, setTesting] = useState<UserChannel | null>(null);
  const alive = useRef(true);
  const [now] = useState(() => Date.now());

  const refresh = useCallback(
    () =>
      getMine().then(
        (m) => {
          setMine(m);
          setFailed(null);
        },
        (err: unknown) => {
          setFailed(handle(err));
        },
      ),
    [handle],
  );
  useEffect(() => {
    alive.current = true;
    void refresh();
    return () => {
      alive.current = false;
    };
  }, [refresh]);

  // Холбоос нээлттэй үед Telegram талд дуусахыг хүлээнэ.
  useEffect(() => {
    if (!link) return;
    const timer = setInterval(() => {
      if (Date.now() > Date.parse(link.expires_at)) {
        setLink(null);
        setNotice({ text: t('Холбоосын хугацаа дууслаа. Дахин холбоно уу'), bad: true });
        return;
      }
      getMine().then(
        (m) => {
          if (!alive.current || !m.telegram.linked) return;
          setMine(m);
          setLink(null);
          setNotice({ text: t('Telegram холбогдлоо') });
        },
        () => undefined,
      );
    }, LINK_POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [link]);

  const run = async (f: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setNotice(null);
    try {
      await f();
    } catch (err) {
      setNotice({ text: handle(err), bad: true });
      await refresh();
    }
    setBusy(false);
  };
  const save = (next: MyNotifications) =>
    run(async () => {
      setMine(next);
      setMine(await saveMine(next));
      setNotice({ text: t('Хадгаллаа') });
    });
  const test = async (channel: UserChannel) => {
    setTesting(channel);
    await run(async () => {
      await testMine(channel);
      for (let i = 0; i < TEST_TRIES && alive.current; i += 1) {
        await new Promise((r) => setTimeout(r, TEST_POLL_MS));
        const r = (await getMine())[channel]?.last_test;
        if (r && r.status !== 'pending') {
          setNotice(
            r.status === 'sent'
              ? { text: t('Туршилтын мэдэгдэл илгээгдлээ. Ирсэн эсэхийг шалгана уу') }
              : { text: deliveryText(r), bad: true },
          );
          return;
        }
      }
      setNotice({ text: t('Туршилт дараалалд байна, удахгүй очно') });
    });
    setTesting(null);
  };

  return (
    <section className="settings-main nt" aria-labelledby="nt-title">
      <header className="settings-main__head">
        <div>
          <h1 id="nt-title">{t('Миний мэдэгдэл')}</h1>
          <p className="nm-muted">
            {t('Таны харах эрхтэй машины анхааруулгыг хаашаа илгээхийг сонгоно. Энэ тохиргоо зөвхөн танд хамаарна.')}
          </p>
        </div>
      </header>
      <p className={`settings-main__notice${notice?.bad ? ' is-bad' : ''}`} role="status" aria-live="polite">
        {notice?.text}
      </p>
      {block && <TenantBlockedNotice block={block} />}
      {!block && !mine && failed === null && <p className="nm-muted">{t('Ачаалж байна…')}</p>}
      {!block && !mine && failed !== null && (
        <div className="nm-empty" role="alert">
          <p>{failed}</p>
          <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" onClick={() => void refresh()}>
            {t('Дахин оролдох')}
          </button>
        </div>
      )}
      {!block && mine && (
        <>
          <div className="nt-card">
            <div className="nt-row">
              <div>
                <h2>{t('И-мэйл')}</h2>
                <p className="nm-muted">{mine.email.address}</p>
              </div>
              <Switch
                on={mine.email.enabled}
                label={t('И-мэйл мэдэгдэл')}
                disabled={busy}
                onToggle={() => void save({ ...mine, email: { ...mine.email, enabled: !mine.email.enabled } })}
              />
            </div>
            <div className="nt-actions">
              <button
                type="button"
                className="nm-btn nm-btn--secondary nm-btn--sm"
                disabled={busy}
                onClick={() => void test('email')}
              >
                {testing === 'email' ? t('Илгээж байна…') : t('Туршиж үзэх')}
              </button>
            </div>
          </div>

          <div className="nt-card">
            <div className="nt-row">
              <div>
                <h2>Telegram</h2>
                <p className="nm-muted">
                  {!mine.telegram.available
                    ? t('Энэ системд Telegram тохируулагдаагүй байна')
                    : mine.telegram.linked
                      ? t('Холбогдсон: {0}', mine.telegram.name ?? 'Telegram')
                      : t('Утсанд шууд ирнэ. Холбоход нэг минут болно')}
                </p>
              </div>
              {mine.telegram.linked && (
                <Switch
                  on={mine.telegram.enabled}
                  label={t('Telegram мэдэгдэл')}
                  disabled={busy}
                  onToggle={() =>
                    void save({ ...mine, telegram: { ...mine.telegram, enabled: !mine.telegram.enabled } })
                  }
                />
              )}
            </div>
            {mine.telegram.linked && (
              <div className="nt-actions">
                {mine.telegram.available && (
                  <button
                    type="button"
                    className="nm-btn nm-btn--secondary nm-btn--sm"
                    disabled={busy}
                    onClick={() => void test('telegram')}
                  >
                    {testing === 'telegram' ? t('Илгээж байна…') : t('Туршиж үзэх')}
                  </button>
                )}
                <button
                  type="button"
                  className="nm-btn nm-btn--ghost nm-btn--sm"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await removeLink();
                      await refresh();
                      setNotice({ text: t('Telegram салгалаа') });
                    })
                  }
                >
                  {t('Салгах')}
                </button>
              </div>
            )}
            {mine.telegram.available && !mine.telegram.linked && !link && (
              <div className="nt-actions">
                <button
                  type="button"
                  className="nm-btn nm-btn--secondary nm-btn--sm"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      setCopied(false);
                      setLink(await createLink());
                    })
                  }
                >
                  {t('Telegram холбох')}
                </button>
              </div>
            )}
            {link && (
              <div className="nt-link">
                <p>
                  {rich(
                    t(
                      'Доорх товчоор Telegram-ыг нээгээд {0} дарна уу. Холбоос 10 минут хүчинтэй, зөвхөн танд зориулагдсан тул бусдад бүү дамжуулаарай.',
                    ),
                    <span className="nm-strong">Start</span>,
                  )}
                </p>
                <div className="nt-actions">
                  <a
                    className="nm-btn nm-btn--primary nm-btn--sm"
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {t('Telegram нээх')}
                  </a>
                  <button
                    type="button"
                    className="nm-btn nm-btn--ghost nm-btn--sm"
                    onClick={() => {
                      navigator.clipboard.writeText(link.url).then(
                        () => {
                          setCopied(true);
                        },
                        () => {
                          setNotice({ text: t('Хуулж чадсангүй'), bad: true });
                        },
                      );
                    }}
                  >
                    {copied ? t('Хуулсан') : t('Холбоос хуулах')}
                  </button>
                  <span className="nm-muted" role="status">
                    {t('Холбогдохыг хүлээж байна…')}
                  </span>
                </div>
              </div>
            )}
          </div>

          {mine.morning_brief && (
            <div className="nt-card">
              <h2>{t('Өглөөний товч мэдээ')}</h2>
              <p className="nm-muted">
                {t(
                  'Админ танд асаасан. Өглөө 07:30-д анхаарах зүйл байвал Telegram-аа асаасан бол түүгээр, үгүй бол и-мэйлээр ирнэ. Цуцлуулах бол админдаа хэлнэ үү.',
                )}
              </p>
            </div>
          )}

          <div className="nt-card">
            <h2>{t('Ямар үед')}</h2>
            <label className="nt-row">
              <span>
                {t('Түвшин')}
                <span className="nm-muted nt-sub">{t('Үүнээс доош түвшнийх зөвхөн анхааруулгын төвд харагдана')}</span>
              </span>
              <select
                className="nm-select"
                value={mine.min_severity}
                disabled={busy}
                onChange={(e) => void save({ ...mine, min_severity: e.target.value as Severity })}
              >
                {(Object.keys(SEVERITY_HINT) as Severity[]).map((s) => (
                  <option key={s} value={s}>
                    {SEVERITY_HINT[s]}
                  </option>
                ))}
              </select>
            </label>
            <div className="nt-row">
              <span>
                {t('Чимээгүй цаг')}
                <span className="nm-muted nt-sub">
                  {t(
                    'Энэ хооронд мэдэгдэл илгээхгүй. SOS дохио үргэлж ирнэ. {0} цагаар.',
                    zoneLabel(mine.timezone, now),
                  )}{' '}
                  <Link href="/settings/preferences">{t('Цагийн бүс солих')}</Link>
                </span>
              </span>
              <Switch
                on={mine.quiet_hours !== null}
                label={t('Чимээгүй цаг')}
                disabled={busy}
                onToggle={() => void save({ ...mine, quiet_hours: mine.quiet_hours ? null : DEFAULT_QUIET })}
              />
            </div>
            {mine.quiet_hours && (
              <QuietHours
                key={`${mine.quiet_hours.from}-${mine.quiet_hours.to}`}
                value={mine.quiet_hours}
                disabled={busy}
                onSave={(quiet_hours) => void save({ ...mine, quiet_hours })}
              />
            )}
          </div>
          <ThisComputer
            pushKey={mine.push?.public_key ?? null}
            user={mine.email.address}
            testing={testing === 'push'}
            onTest={() => void test('push')}
          />
          <p className="nm-muted nt-foot">
            {t(
              'Минутад 5-аас олон анхааруулга гарвал нэг мессежид нэгтгэнэ. Түвшнийг анхааруулгын дүрэм бүрд тохируулна.',
            )}
          </p>
        </>
      )}
    </section>
  );
}

function QuietHours({
  value,
  disabled,
  onSave,
}: {
  value: { from: string; to: string };
  disabled: boolean;
  onSave: (v: { from: string; to: string }) => void;
}) {
  const [draft, setDraft] = useState(value);
  const changed = draft.from !== value.from || draft.to !== value.to;
  const valid = draft.from !== '' && draft.to !== '' && draft.from !== draft.to;
  return (
    <form
      className="nt-actions"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onSave(draft);
      }}
    >
      {(['from', 'to'] as const).map((k) => (
        <label key={k} className="nt-time">
          <span className="nm-muted">{k === 'from' ? t('Эхлэх#цаг') : t('Дуусах#цаг')}</span>
          <input
            type="time"
            className="nm-input nm-num"
            value={draft[k]}
            disabled={disabled}
            onChange={(e) => {
              setDraft({ ...draft, [k]: e.target.value });
            }}
          />
        </label>
      ))}
      {changed && (
        <button type="submit" className="nm-btn nm-btn--primary nm-btn--sm" disabled={disabled || !valid}>
          {t('Хадгалах')}
        </button>
      )}
    </form>
  );
}
