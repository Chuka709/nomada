'use client';

// Загвар: хадгалсан сонголтыг маягтад буулгах, одоогийн сонголтыг хадгалах. Байгууллагын бүх хүн ашиглана.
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
        if (!cancelled) setMessage({ ok: false, text: `Загварын жагсаалт ачаалагдсангүй. ${onError(err)}` });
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
      setMessage({ ok: false, text: 'Загварын нэрээ бичнэ үү' });
      return;
    }
    const input = build();
    if (!input) return;
    void run(async () => {
      const t = await saveTemplate({ ...input, name: title }, target?.id ?? null);
      setList((cur) =>
        [...(cur ?? []).filter((x) => x.id !== t.id), t].sort((a, b) => a.name.localeCompare(b.name, 'mn')),
      );
      setId(t.id);
      setName(null);
      return `«${t.name}» хадгалагдлаа`;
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
            aria-label="Загвар"
            value={id}
            onChange={(e) => {
              const t = list?.find((x) => x.id === e.target.value);
              setId(e.target.value);
              setAsking(false);
              setMessage(null);
              if (t) onApply(t);
            }}
          >
            <option value="">Загвар сонгох</option>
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
            Хадгалах
          </button>
        )}
        {current && asking && (
          <span className="rep-tpl__ask" role="group" aria-label="Загвар устгах">
            «{current.name}» загварыг бүх хүнээс устгах уу?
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
                  return 'Загвар устлаа';
                });
              }}
            >
              Устгах
            </button>
            <button
              type="button"
              className="nm-btn nm-btn--ghost nm-btn--sm"
              onClick={() => {
                setAsking(false);
              }}
            >
              Болих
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
              {current ? 'Шинээр хадгалах' : 'Загвар болгон хадгалах'}
            </button>
          )
        ) : (
          <span className="rep-tpl__new">
            <input
              className="nm-input"
              aria-label="Загварын нэр"
              placeholder="Жишээ нь: Сарын гүйлт"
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
              Хадгалах
            </button>
            <button
              type="button"
              className="nm-btn nm-btn--ghost"
              onClick={() => {
                setName(null);
              }}
            >
              Болих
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
            Устгах
          </button>
        )}
      </div>
      {current?.author && !current.can_edit && <span className="nm-field__hint">{current.author} үүсгэсэн</span>}
      {name !== null && (
        <span className="nm-field__hint">Доорх сонголт хадгалагдана. Байгууллагын бүх хүнд харагдана.</span>
      )}
      {message && (
        <span className={message.ok ? 'nm-field__hint' : 'nm-field__error'} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </span>
      )}
    </div>
  );
}
