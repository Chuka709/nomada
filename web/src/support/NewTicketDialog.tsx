'use client';
import { useRef, useState } from 'react';
import { Dialog } from '@/ui/dialogs';
import { Field } from '@/ui/fields';
import { openTicket, type TicketDetail } from './support-api';
import { CATEGORIES, CATEGORY_LABEL, type Category, MAX_BODY } from './ticket-text';

const BODY_HINT: Record<Category, string> = {
  problem: 'Аль хуудсанд, юу хийхэд, хэзээ гарсан. Машинтай холбоотой бол улсын дугаарыг нь бичээрэй',
  question: 'Юу хийх гэж байгаагаа бичээрэй',
  device: 'Машины улсын дугаар, төхөөрөмжийн загвар, хэзээнээс',
  billing: 'Нэхэмжлэлийн дугаар байвал бичээрэй',
  idea: 'Юу дутагдаж байгаа, ямар ажилд хэрэгтэйг бичээрэй',
};

export function NewTicketDialog({
  onClose,
  onDone,
  onError,
}: {
  onClose: () => void;
  onDone: (t: TicketDetail) => void;
  onError: (err: unknown) => string;
}) {
  const [category, setCategory] = useState<Category>('problem');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [urgent, setUrgent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Хариу тасарсны дараа дахин илгээвэл хоёр хүсэлт үүсэхгүй; агуулга өөрчлөгдвөл шинэ ID.
  const sent = useRef<{ key: string; id: string } | null>(null);
  return (
    <Dialog title="Дэмжлэгт бичих" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const t = { category, subject: subject.trim(), body: body.trim(), urgent };
          if (t.subject.length < 3 || !t.body) {
            setError('Гарчиг (3-аас дээш тэмдэгт), тайлбараа бичнэ үү');
            return;
          }
          const key = JSON.stringify(t);
          if (sent.current?.key !== key) sent.current = { key, id: crypto.randomUUID() };
          setBusy(true);
          setError(null);
          openTicket({ ...t, id: sent.current.id }).then(onDone, (err: unknown) => {
            setError(onError(err));
            setBusy(false);
          });
        }}
      >
        <div className="nm-dialog__body sup-form">
          <Field label="Төрөл">
            {(id) => (
              <select
                id={id}
                className="nm-select"
                value={category}
                onChange={(e) => {
                  setCategory(CATEGORIES.find((c) => c === e.target.value) ?? 'problem');
                }}
              >
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {CATEGORY_LABEL[c]}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Гарчиг">
            {(id) => (
              <input
                id={id}
                className="nm-input"
                required
                minLength={3}
                maxLength={150}
                autoComplete="off"
                value={subject}
                onChange={(e) => {
                  setSubject(e.target.value);
                }}
              />
            )}
          </Field>
          <Field label="Тайлбар" hint={BODY_HINT[category]}>
            {(id) => (
              <textarea
                id={id}
                className="nm-input nm-reply__text"
                required
                rows={6}
                maxLength={MAX_BODY}
                value={body}
                onChange={(e) => {
                  setBody(e.target.value);
                }}
              />
            )}
          </Field>
          <label className="sup-urgent">
            <input
              type="checkbox"
              className="nm-check"
              checked={urgent}
              onChange={(e) => {
                setUrgent(e.target.checked);
              }}
            />
            <span>
              Яаралтай
              <span className="nm-field__hint">Ажил зогссон, олон машин харагдахгүй байгаа үед</span>
            </span>
          </label>
          {error && (
            <p className="nm-field__error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="nm-dialog__footer">
          <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
            Болих
          </button>
          <button type="submit" className="nm-btn nm-btn--primary" disabled={busy}>
            {busy ? 'Илгээж байна…' : 'Илгээх'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
