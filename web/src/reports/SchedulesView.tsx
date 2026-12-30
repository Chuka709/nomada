'use client';

// Тайлан → Хуваарь: загварыг өдөр, долоо хоног, сар бүр гаргаж и-мэйлээр илгээх (M03, ADR-0020 §5).
import { t } from '@/i18n/t';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { Confirm } from '@/ui/dialogs';
import {
  deleteSchedule,
  leaveSchedule,
  listSchedules,
  listTemplates,
  type ReportSchedule,
  type ReportTemplate,
  saveSchedule,
} from './reports-api';
import { failText, nextText, PERIOD_TEXT, toInput, whenLabel } from './schedule-format';
import { ScheduleDialog } from './ScheduleDialog';

type Open = { what: 'edit'; schedule: ReportSchedule | null } | { what: 'delete' | 'leave'; schedule: ReportSchedule };

export default function SchedulesView() {
  const { block, handle } = useSettingsErrors();
  const [data, setData] = useState<{ schedules: ReportSchedule[]; templates: ReportTemplate[] } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; bad?: boolean } | null>(null);

  const refresh = useCallback(
    () =>
      Promise.all([listSchedules(), listTemplates()]).then(
        ([schedules, templates]) => {
          setData({ schedules, templates });
          setFailed(null);
        },
        (err: unknown) => {
          setFailed(handle(err));
        },
      ),
    [handle],
  );
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const show = (o: Open): void => {
    setNotice(null);
    setOpen(o);
  };
  const close = (): void => {
    setOpen(null);
    void refresh();
  };
  const toggle = async (s: ReportSchedule): Promise<void> => {
    // Бүх хүлээн авагч нь татгалзсан: асаахын өмнө хүн сонгоно.
    if (s.recipients.length === 0) {
      show({ what: 'edit', schedule: s });
      return;
    }
    setBusy(true);
    try {
      await saveSchedule({ ...toInput(s), enabled: !s.enabled }, s.id);
      setNotice({
        text: s.enabled
          ? t('«{0}» хуваарийг унтраалаа', s.template_name)
          : t('«{0}» хуваарийг асаалаа', s.template_name),
      });
    } catch (err) {
      setNotice({ text: handle(err), bad: true });
    }
    await refresh();
    setBusy(false);
  };
  const { schedules, templates } = data ?? { schedules: [], templates: [] };

  return (
    <section className="settings-main rep-sch" aria-labelledby="sch-title">
      <Link href="/reports" className="rep-sch__back">
        {t('← Тайлан')}
      </Link>
      <header className="settings-main__head">
        <div>
          <h1 id="sch-title">{t('Хуваарьт тайлан')}</h1>
          <p className="nm-muted">
            {t('Хадгалсан загварыг тогтмол гаргаж, бэлэн болмогц и-мэйлээр холбоосыг нь илгээнэ.')}
          </p>
        </div>
        {data !== null && !block && templates.length > 0 && (
          <button
            type="button"
            className="nm-btn nm-btn--primary nm-btn--sm"
            onClick={() => {
              show({ what: 'edit', schedule: null });
            }}
          >
            {t('Хуваарь нэмэх')}
          </button>
        )}
      </header>
      <p className={`settings-main__notice${notice?.bad ? ' is-bad' : ''}`} role="status" aria-live="polite">
        {notice?.text}
      </p>
      {block && <TenantBlockedNotice block={block} />}
      {!block && data === null && failed === null && <p className="nm-muted">{t('Ачаалж байна…')}</p>}
      {!block && failed !== null && (
        <div className="nm-empty" role="alert">
          <p>{failed}</p>
          <button type="button" className="nm-btn nm-btn--secondary nm-btn--sm" onClick={() => void refresh()}>
            {t('Дахин оролдох')}
          </button>
        </div>
      )}
      {!block && data !== null && schedules.length === 0 && (
        <div className="nm-empty">
          <p className="nm-strong">{t('Хуваарь алга')}</p>
          {templates.length > 0 ? (
            <p className="nm-muted">{t('Жишээ нь өглөө бүр 08:00-д өчигдрийн гүйлтийг и-мэйлээр аваарай.')}</p>
          ) : (
            <>
              <p className="nm-muted">
                {t('Эхлээд тайлангийн сонголтоо загвар болгон хадгална. Дараа нь хуваарьт тавина.')}
              </p>
              <Link href="/reports" className="nm-btn nm-btn--secondary nm-btn--sm">
                {t('Загвар үүсгэх')}
              </Link>
            </>
          )}
        </div>
      )}
      {!block && schedules.length > 0 && (
        <div className="ar-scroll">
          <table className="nm-table uf-table ar-table">
            <thead>
              <tr>
                <th>{t('Тайлан#нэг')}</th>
                <th>{t('Хүлээн авагч#олон')}</th>
                <th>{t('Дараагийнх')}</th>
                <th>{t('Төлөв')}</th>
                <th>
                  <span className="nm-sr">{t('Үйлдэл')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {schedules.map((s) => (
                <tr key={s.id} className={s.enabled ? undefined : 'is-off'}>
                  <td>
                    <span className="nm-strong">{s.template_name}</span>
                    <span className="nm-muted ar-table__text">
                      {whenLabel(s)} · {PERIOD_TEXT[s.frequency]}
                    </span>
                  </td>
                  <td>
                    <ul className="rep-sch__people">
                      {s.recipients.map((r) => (
                        <li key={r.id}>
                          {r.name}
                          {r.state === 'failed' && <span className="rep-sch__bad"> · {failText(r.error)}</span>}
                          {r.state === 'pending' && <span className="nm-muted"> {t('· илгээж байна')}</span>}
                        </li>
                      ))}
                      {s.recipients.length === 0 && <li className="nm-muted">{t('Хүлээн авагчгүй')}</li>}
                    </ul>
                  </td>
                  <td className="rep-sch__next">{nextText(s)}</td>
                  <td>
                    {s.can_edit ? (
                      <button
                        type="button"
                        role="switch"
                        className="ar-switch"
                        aria-checked={s.enabled}
                        aria-label={t('«{0}» хуваарь', s.template_name)}
                        disabled={busy}
                        onClick={() => void toggle(s)}
                      >
                        <span aria-hidden="true" />
                        {s.enabled ? t('Асаалттай') : t('Унтраалттай')}
                      </button>
                    ) : s.enabled ? (
                      t('Асаалттай')
                    ) : (
                      t('Унтраалттай')
                    )}
                  </td>
                  <td className="is-num uf-table__actions">
                    {s.can_edit ? (
                      (
                        [
                          ['edit', t('Засах')],
                          ['delete', t('Устгах')],
                        ] as const
                      ).map(([what, label]) => (
                        <button
                          key={what}
                          type="button"
                          className={`nm-btn nm-btn--ghost nm-btn--sm${what === 'delete' ? ' uf-table__del' : ''}`}
                          onClick={() => {
                            show({ what, schedule: s });
                          }}
                        >
                          {label}
                        </button>
                      ))
                    ) : (
                      <button
                        type="button"
                        className="nm-btn nm-btn--ghost nm-btn--sm"
                        onClick={() => {
                          show({ what: 'leave', schedule: s });
                        }}
                      >
                        {t('Хүлээн авахаа болих')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {open?.what === 'edit' && (
        <ScheduleDialog
          schedule={open.schedule}
          templates={templates}
          onClose={close}
          onError={handle}
          onSaved={(s) => {
            close();
            setNotice({
              text: s.enabled
                ? t('Хадгаллаа. Дараагийн тайлан {0}-д илгээгдэнэ', nextText(s))
                : t('Хадгаллаа. Хуваарь унтраалттай'),
            });
          }}
        />
      )}
      {open?.what === 'delete' && (
        <Confirm
          title={t('«{0}» хуваарийг устгах уу?', open.schedule.template_name)}
          text={t('Цаашид илгээхгүй. Гарсан тайлан, загвар хэвээр үлдэнэ.')}
          action={t('Устгах')}
          run={() => deleteSchedule(open.schedule.id)}
          onDone={() => {
            close();
            setNotice({ text: t('Хуваарийг устгалаа') });
          }}
          onClose={close}
          onError={handle}
        />
      )}
      {open?.what === 'leave' && (
        <Confirm
          title={t('«{0}» тайланг хүлээн авахаа болих уу?', open.schedule.template_name)}
          text={t('Танд дахин илгээхгүй. Буцааж нэмүүлэхийг хуваарийн эзнээс хүснэ.')}
          action={t('Хүлээн авахаа болих')}
          run={() => leaveSchedule(open.schedule.id)}
          onDone={() => {
            close();
            setNotice({ text: t('Танд дахин илгээхгүй') });
          }}
          onClose={close}
          onError={handle}
        />
      )}
    </section>
  );
}
