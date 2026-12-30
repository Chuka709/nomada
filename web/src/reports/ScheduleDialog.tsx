'use client';

import { t as tr } from '@/i18n/t';
import { useEffect, useState } from 'react';
import { PickList } from '@/alerts/PickList';
import { Dialog } from '@/ui/dialogs';
import { Field } from '@/ui/fields';
import {
  listRecipients,
  type ReportPerson,
  type ReportSchedule,
  type ReportTemplate,
  saveSchedule,
  type ScheduleInput,
} from './reports-api';
import { cleaned, FREQUENCIES, hourText, PERIOD_TEXT, toInput, WEEKDAYS } from './schedule-format';

const MAX_RECIPIENTS = 20;
const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

export function ScheduleDialog({
  schedule,
  templates,
  onClose,
  onSaved,
  onError,
}: {
  schedule: ReportSchedule | null;
  templates: readonly ReportTemplate[];
  onClose: () => void;
  onSaved: (s: ReportSchedule) => void;
  onError: (err: unknown) => string;
}) {
  const [draft, setDraft] = useState<ScheduleInput>(() =>
    schedule
      ? toInput(schedule)
      : {
          template_id: templates[0]?.id ?? '',
          frequency: 'daily',
          weekday: null,
          month_day: null,
          hour: 8,
          enabled: true,
          recipient_ids: [],
        },
  );
  const [people, setPeople] = useState<ReportPerson[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ field: 'people' | 'form'; text: string } | null>(null);
  const fresh = schedule === null;

  useEffect(() => {
    let cancelled = false;
    listRecipients().then(
      (list) => {
        if (cancelled) return;
        setPeople(list);
        const me = list.find((p) => p.me);
        if (fresh && me) setDraft((d) => (d.recipient_ids.length === 0 ? { ...d, recipient_ids: [me.id] } : d));
      },
      (err: unknown) => {
        if (cancelled) return;
        setPeople([]);
        setError({ field: 'people', text: tr('Хүмүүсийн жагсаалт ачаалагдсангүй. {0}', onError(err)) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [fresh, onError]);

  // Админ нэмсэн хүн миний жагсаалтад байхгүй байж болно: хасагдахгүй.
  const options = people && [
    ...people.map((p) => ({ id: p.id, name: p.me ? tr('{0} (би)', p.name) : p.name, note: p.email })),
    ...(schedule?.recipients ?? [])
      .filter((r) => !people.some((p) => p.id === r.id))
      .map((r) => ({ id: r.id, name: r.name })),
  ];
  const submit = async (): Promise<void> => {
    if (draft.recipient_ids.length === 0) {
      setError({ field: 'people', text: tr('Дор хаяж нэг хүлээн авагч сонгоно уу') });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onSaved(await saveSchedule(cleaned(draft), schedule?.id ?? null));
    } catch (err) {
      setError({ field: 'form', text: onError(err) });
      setBusy(false);
    }
  };

  return (
    <Dialog title={schedule ? tr('Хуваарь засах') : tr('Шинэ хуваарь')} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="nm-dialog__body uf-dialog__fields">
          <Field label={tr('Загвар#тайлан')}>
            {(id) => (
              <select
                id={id}
                className="nm-select"
                value={draft.template_id}
                onChange={(e) => {
                  setDraft({ ...draft, template_id: e.target.value });
                }}
              >
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <div className="nm-field">
            <span className="nm-field__label">{tr('Давтамж')}</span>
            <div className="nm-segmented rep-sch__freq" role="group" aria-label={tr('Давтамж')}>
              {FREQUENCIES.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  aria-pressed={draft.frequency === f.key}
                  onClick={() => {
                    setDraft({ ...draft, frequency: f.key });
                  }}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <span className="nm-field__hint">{PERIOD_TEXT[draft.frequency]}</span>
          </div>
          <div className="rep-sch__when">
            {draft.frequency === 'weekly' && (
              <Field label={tr('Гараг')}>
                {(id) => (
                  <select
                    id={id}
                    className="nm-select"
                    value={draft.weekday ?? 1}
                    onChange={(e) => {
                      setDraft({ ...draft, weekday: Number(e.target.value) });
                    }}
                  >
                    {WEEKDAYS.map((w, i) => (
                      <option key={w} value={i + 1}>
                        {w}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            )}
            {draft.frequency === 'monthly' && (
              <Field label={tr('Сарын өдөр')}>
                {(id) => (
                  <select
                    id={id}
                    className="nm-select"
                    value={draft.month_day ?? 1}
                    onChange={(e) => {
                      setDraft({ ...draft, month_day: Number(e.target.value) });
                    }}
                  >
                    {range(1, 28).map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            )}
            <Field label={tr('Цаг#мөч')}>
              {(id) => (
                <select
                  id={id}
                  className="nm-select"
                  value={draft.hour}
                  onChange={(e) => {
                    setDraft({ ...draft, hour: Number(e.target.value) });
                  }}
                >
                  {range(0, 23).map((h) => (
                    <option key={h} value={h}>
                      {hourText(h)}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </div>
          <div className="rep-sch__pick">
            {' '}
            <PickList
              label={tr('Хүлээн авагч#олон')}
              hint={tr('Хүн бүр зөвхөн өөрийнхөө харах эрхтэй машины тайланг авна')}
              options={options}
              value={draft.recipient_ids}
              max={MAX_RECIPIENTS}
              onChange={(recipient_ids) => {
                setDraft({ ...draft, recipient_ids });
              }}
            />
          </div>
          {error && (
            <p className="nm-field__error uf-dialog__error" role="alert">
              {error.text}
            </p>
          )}
        </div>
        <div className="nm-dialog__footer">
          <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
            {tr('Болих')}
          </button>
          <button type="submit" className="nm-btn nm-btn--primary" disabled={busy || draft.template_id === ''}>
            {busy ? tr('Хадгалж байна…') : tr('Хадгалах')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
