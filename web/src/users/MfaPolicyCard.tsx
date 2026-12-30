'use client';
import { t } from '@/i18n/t';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Switch } from '@/notifications/Switch';
import { Confirm } from '@/ui/dialogs';
import { applyMfaPolicy, getMfaPolicy, getMyMfa, type MfaPolicy, setMfaPolicy } from './mfa-api';

interface Loaded extends MfaPolicy {
  /** Өөрөө асаасан хүн л бусдаас шаардана. */
  mine: boolean | null;
}
const load = async (): Promise<Loaded> => {
  const [p, me] = await Promise.all([getMfaPolicy(), getMyMfa().catch(() => null)]);
  return { ...p, mine: me?.enabled ?? null };
};

/** Байгууллагын бодлого: бүх ажилтан хоёр шатлалтаар нэвтэрнэ. */
export function MfaPolicyCard({ onError }: { onError: (err: unknown) => string }) {
  const [policy, setPolicy] = useState<Loaded | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  useEffect(() => {
    let cancelled = false;
    load().then(
      (p) => {
        if (!cancelled) setPolicy(p);
      },
      (err: unknown) => {
        if (!cancelled) setNote({ text: onError(err), bad: true });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [onError]);

  const show = (p: MfaPolicy) => {
    setPolicy((old) => old && { ...old, ...p });
  };
  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    setNote(null);
    try {
      setNote({ text: await work(), bad: false });
    } catch (err) {
      setNote({ text: onError(err), bad: true });
    }
    setBusy(false);
  };
  const apply = () =>
    run(async () => {
      const p = await applyMfaPolicy(show);
      return p.remaining === 0 ? t('Бүх ажилтанд заавал боллоо') : '';
    });
  const turnOff = () =>
    run(async () => {
      show(await setMfaPolicy(false));
      return t('Заавал биш боллоо. Аль хэдийн асаасан хүнийх хэвээр');
    });

  if (!policy && !note) return null;
  const blocked = policy !== null && !policy.everyone && policy.mine !== true;
  return (
    <div className="nt-card us-policy">
      {policy && (
        <div className="nt-row">
          <span>
            {t('Бүх ажилтан хоёр шатлалтаар нэвтрэх')}
            <span className="nm-muted nt-sub">
              {blocked && policy.mine === false ? (
                <>
                  {t('Эхлээд өөрөө асаана уу:')} <Link href="/settings/sessions">{t('Нэвтэрсэн төхөөрөмж')}</Link>
                </>
              ) : blocked ? (
                t('Асаалттай эсэхийг одоо мэдэх боломжгүй байна')
              ) : (
                t('Унтраалттай үед зөвхөн хэрэглэгч удирдах, команд илгээх эрхтэй хүнд заавал')
              )}
            </span>
          </span>
          <Switch
            on={policy.everyone}
            label={t('Бүх ажилтан хоёр шатлалтаар нэвтрэх')}
            disabled={busy || blocked}
            onToggle={() => {
              if (policy.everyone) void turnOff();
              else setAsking(true);
            }}
          />
        </div>
      )}
      {policy && policy.remaining > 0 && (
        <div className="nt-row">
          <span role="status">{t('{0} хүнд хараахан хүрээгүй байна', String(policy.remaining))}</span>
          <button
            type="button"
            className="nm-btn nm-btn--secondary nm-btn--sm"
            disabled={busy}
            onClick={() => void apply()}
          >
            {busy ? t('Хэрэгжүүлж байна…') : t('Үргэлжлүүлэх')}
          </button>
        </div>
      )}
      {note && (
        <p className={note.bad ? 'wh-bad' : 'nm-muted'} role="status">
          {note.text}
        </p>
      )}
      {asking && (
        <Confirm
          title={t('Бүх ажилтанд заавал болгох уу?')}
          text={t(
            'Апп холбоогүй ажилтнууд одоо бүх төхөөрөмжөөсөө гарч, дахин нэвтрэхдээ утсандаа баталгаажуулах апп холбоно. Хадгалаагүй ажил нь алдагдана. Урьдчилж мэдэгдээрэй.',
          )}
          action={t('Заавал болгох')}
          tone="primary"
          run={() => setMfaPolicy(true)}
          onDone={(p) => {
            setAsking(false);
            show(p);
            void apply();
          }}
          onClose={() => {
            setAsking(false);
          }}
          onError={onError}
        />
      )}
    </div>
  );
}
