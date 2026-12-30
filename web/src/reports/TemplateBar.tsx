'use client';

// Загвар: хадгалсан сонголтыг маягтад буулгах, одоогийн сонголтыг хадгалах. Байгууллагын бүх хүн ашиглана.
import { localeTag, t as tr } from '@/i18n/t';
import { type KeyboardEvent, useEffect, useState } from 'react';
import { deleteTemplate, listTemplates, type ReportTemplate, saveTemplate, type TemplateInput } from './reports-api';

export function TemplateBar({
  build,
  onApply,
  onError,
}: {
  /** Маягтын одоогийн сонголт; дутуу бол алдааг маягт өөрөө харуулж null буцаана. */
  build: () => Omit<TemplateInput, 'name'> | null;
  onApply: (t: ReportTemplate) => void;
  onError: (err: unknown) => string;
}) {
  const [list, setList] = useState<ReportTemplate[] | null>(null);
  const [id, setId] = useState('');
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const current = list?.find((t) => t.id === id);

  useEffect(() => {
    let cancelled = false;
    listTemplates().then(
      (l) => {
        if (!cancelled) setList(l);
      },
      (err: unknown) => {
        // Загваргүй ч тайлан гаргаж болно.
        if (!cancelled) setMessage({ ok: false, text: tr('Загварын жагсаалт ачаалагдсангүй. {0}', onError(err)) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [onError]);

  const run = async (work: () => Promise<string>): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      setMessage({ ok: true, text: await work() });
    } catch (err) {
      setMessage({ ok: false, text: onError(err) });
    } finally {
      setBusy(false);
    }
  };
  const save = (target: ReportTemplate | null): void => {
    const title = (target?.name ?? name ?? '').trim();
    if (title === '') {
      setMessage({ ok: false, text: tr('Загварын нэрээ бичнэ үү') });
      return;
    }
    const input = build();
    if (!input) return;
    void run(async () => {
      const t = await saveTemplate({ ...input, name: title }, target?.id ?? null);
      setList((cur) =>
        [...(cur ?? []).filter((x) => x.id !== t.id), t].sort((a, b) => a.name.localeCompare(b.name, localeTag())),
      );
      setId(t.id);
      setName(null);
      return tr('«{0}» хадгалагдлаа', t.name);
    });
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Enter') {
      // Гадна талын маягтыг илгээхгүй.
      e.preventDefault();
      save(null);
    } else if (e.key === 'Escape') setName(null);
  };

  return (
    <div className="rep-tpl">
      <div className="rep-tpl__row">
        {(list?.length ?? 0) > 0 && (
          <select
            className="nm-select rep-tpl__select"
            aria-label={tr('Загвар#тайлан')}
            value={id}
            onChange={(e) => {
              const t = list?.find((x) => x.id === e.target.value);
              setId(e.target.value);
              setAsking(false);
              setMessage(null);
              if (t) onApply(t);
            }}
          >
            <option value="">{tr('Загвар сонгох')}</option>
            {list?.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        )}
        {current?.can_edit && !asking && name === null && (
          <button
            type="button"
            className="nm-btn nm-btn--secondary"
            disabled={busy}
            onClick={() => {
              save(current);
            }}
          >
            {tr('Хадгалах')}
          </button>
        )}
        {current && asking && (
          <span className="rep-tpl__ask" role="group" aria-label={tr('Загвар устгах')}>
            {tr('«{0}» загварыг бүх хүнээс устгах уу?', current.name)}
            <button
              type="button"
              className="nm-btn nm-btn--danger nm-btn--sm"
              disabled={busy}
              onClick={() => {
                void run(async () => {
                  await deleteTemplate(current.id);
                  setList((cur) => (cur ?? []).filter((x) => x.id !== current.id));
                  setId('');
                  setAsking(false);
                  return tr('Загвар устлаа');
                });
              }}
            >
              {tr('Устгах')}
            </button>
            <button
              type="button"
              className="nm-btn nm-btn--ghost nm-btn--sm"
              onClick={() => {
                setAsking(false);
              }}
            >
              {tr('Болих')}
            </button>
          </span>
        )}
        {name === null ? (
          !asking && (
            <button
              type="button"
              className="nm-btn nm-btn--secondary"
              onClick={() => {
                setName('');
                setMessage(null);
              }}
            >
              {current ? tr('Шинээр хадгалах') : tr('Загвар болгон хадгалах')}
            </button>
          )
        ) : (
          <span className="rep-tpl__new">
            <input
              className="nm-input"
              aria-label={tr('Загварын нэр')}
              placeholder={tr('Жишээ нь: Сарын гүйлт')}
              maxLength={100}
              autoFocus
              value={name}
              onKeyDown={onKey}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
            <button
              type="button"
              className="nm-btn nm-btn--secondary"
              disabled={busy}
              onClick={() => {
                save(null);
              }}
            >
              {tr('Хадгалах')}
            </button>
            <button
              type="button"
              className="nm-btn nm-btn--ghost"
              onClick={() => {
                setName(null);
              }}
            >
              {tr('Болих')}
            </button>
          </span>
        )}
        {current?.can_edit && !asking && name === null && (
          <button
            type="button"
            className="nm-btn nm-btn--ghost"
            disabled={busy}
            onClick={() => {
              setAsking(true);
            }}
          >
            {tr('Устгах')}
          </button>
        )}
      </div>
      {current?.author && !current.can_edit && (
        <span className="nm-field__hint">{tr('{0} үүсгэсэн', current.author)}</span>
      )}
      {name !== null && (
        <span className="nm-field__hint">{tr('Доорх сонголт хадгалагдана. Байгууллагын бүх хүнд харагдана.')}</span>
      )}
      {message && (
        <span className={message.ok ? 'nm-field__hint' : 'nm-field__error'} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </span>
      )}
    </div>
  );
}
