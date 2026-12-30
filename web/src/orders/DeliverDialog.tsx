'use client';
/* eslint-disable @next/next/no-img-element -- зураг session cookie-той proxy-гоор ирдэг */
// Хүргэсэн гэж тэмдэглэх (баталгаатай эсвэл үгүй), дараа нь баталгаа нэмэх, залруулах.
import { t } from '@/i18n/t';
import { useRef, useState } from 'react';
import { GeofencesError } from '@/geofences/geofence-api';
import { shrink } from '@/places/photos-api';
import { Dialog } from '@/ui/dialogs';
import { Field } from '@/ui/fields';
import { localParts, zonedIso } from './order-time';
import {
  addOrderFile,
  addProof,
  getOrder,
  MAX_PROOF_PHOTOS,
  type Order,
  type OrderDetail,
  orderFileUrl,
  setOrderStatus,
} from './orders-api';
import { SignaturePad } from './SignaturePad';

export default function DeliverDialog({
  order,
  mode,
  tz,
  onDone,
  onClose,
  onError,
}: {
  order: OrderDetail;
  /** `proof` — аль хэдийн хүргэсэн захиалгын баталгаа. */
  mode: 'deliver' | 'proof';
  tz: string;
  onDone: (o: Order) => void;
  onClose: () => void;
  onError: (err: unknown) => string;
}) {
  const old = mode === 'proof' ? order.proofs.find((p) => p.current) : undefined;
  const [opened] = useState(() => localParts(new Date().toISOString(), tz));
  const [when, setWhen] = useState(opened);
  const [recipient, setRecipient] = useState(old?.recipient ?? '');
  const [note, setNote] = useState(old?.note ?? '');
  const [reason, setReason] = useState('');
  const [photos, setPhotos] = useState<string[]>(old?.photos ?? []);
  const [signature, setSignature] = useState<string | null>(old?.signature ?? null);
  const [signing, setSigning] = useState(false);
  const drawn = useRef<(() => Promise<Blob>) | null>(null);
  const [hasDrawn, setHasDrawn] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Ижил хүсэлтийг дахин илгээхэд ижил id: хоёр удаа хадгалагдахгүй. Засаад илгээвэл шинэ id: засвар чимээгүй алдагдахгүй.
  const action = useRef({ body: '', id: '' });
  const actionFor = (b: object): string => {
    const body = JSON.stringify(b);
    if (action.current.body !== body) action.current = { body, id: crypto.randomUUID() };
    return action.current.id;
  };
  const input = useRef<HTMLInputElement>(null);

  const filled = recipient.trim() !== '' || photos.length > 0 || signature !== null || hasDrawn;
  const ready = mode === 'deliver' ? when.date !== '' && when.time !== '' : filled && (!old || reason.trim() !== '');
  const text = (v: string): string | null => v.trim() || null;

  const addPhotos = async (files: File[]) => {
    const room = MAX_PROOF_PHOTOS - photos.length;
    const problems =
      files.length > room ? [t('{0} хүртэл зураг: эхний {1}-г нэмлээ', String(MAX_PROOF_PHOTOS), String(room))] : [];
    const list = files.slice(0, room);
    setError(null);
    for (const [i, f] of list.entries()) {
      setProgress(
        list.length > 1 ? t('Илгээж байна {0}/{1}…', String(i + 1), String(list.length)) : t('Илгээж байна…'),
      );
      try {
        const id = await addOrderFile(order.id, await shrink(f));
        setPhotos((p) => [...p, id]);
      } catch (err) {
        problems.push(onError(err));
        // Нэг файл уншигдахгүй бол (status 0) үлдсэнийг үргэлжлүүлнэ.
        if (!(err instanceof GeofencesError) || err.status !== 0) break;
      }
    }
    setProgress(null);
    if (problems.length > 0) setError(problems.join('. '));
  };

  const save = async (): Promise<Order> => {
    let sign = signature;
    if (drawn.current) {
      sign = await addOrderFile(order.id, await drawn.current());
      // Дараагийн алхам алдаа өгвөл дахин илгээхгүй.
      setSignature(sign);
      setSigning(false);
      setHasDrawn(false);
      drawn.current = null;
    }
    const proof = { recipient: text(recipient), note: text(note), photos, signature: sign };
    if (mode === 'proof') {
      const b = { ...proof, ...(old && { reason: reason.trim() }) };
      await addProof(order.id, { ...b, action_id: actionFor(b) });
      return getOrder(order.id);
    }
    const changed = when.date !== opened.date || when.time !== opened.time;
    const b = {
      status: 'delivered' as const,
      ...(changed && { occurred_at: zonedIso(when.date, when.time, tz) }),
      ...(filled ? { proof } : proof.note !== null && { note: proof.note }),
    };
    return setOrderStatus(order.id, { ...b, action_id: actionFor(b) });
  };
  const title = mode === 'deliver' ? t('Хүргэсэн гэж тэмдэглэх') : old ? t('Баталгаа засварлах') : t('Баталгаа нэмэх');
  return (
    <Dialog title={`№ ${String(order.number)} · ${title}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!ready || progress !== null) return;
          setError(null);
          setProgress(t('Хадгалж байна…'));
          save().then(onDone, (err: unknown) => {
            setError(onError(err));
            setProgress(null);
          });
        }}
      >
        <div className="nm-dialog__body uf-dialog__fields">
          <Field label={t('Хүлээн авсан хүн')} optional={mode === 'deliver'}>
            {(id) => (
              <input
                id={id}
                className="nm-input"
                maxLength={200}
                autoComplete="off"
                autoFocus
                value={recipient}
                onChange={(e) => {
                  setRecipient(e.target.value);
                }}
              />
            )}
          </Field>
          <div className="nm-field" role="group" aria-label={t('Зураг')}>
            <span className="nm-field__label">
              {t('Зураг')} <span className="nm-opt">{t('· {0} хүртэл', MAX_PROOF_PHOTOS)}</span>
            </span>
            {photos.length > 0 && (
              <ul className="photos__grid">
                {photos.map((p, i) => (
                  <li key={p} className="proof-thumb">
                    <img src={orderFileUrl(order.id, p)} alt={t('Зураг {0}', String(i + 1))} />
                    <button
                      type="button"
                      aria-label={t('Зураг {0}-г хасах', String(i + 1))}
                      disabled={progress !== null}
                      onClick={() => {
                        setPhotos(photos.filter((x) => x !== p));
                      }}
                    >
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {photos.length < MAX_PROOF_PHOTOS && (
              <>
                <input
                  ref={input}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  hidden
                  onChange={(e) => {
                    const files = [...(e.target.files ?? [])];
                    e.target.value = '';
                    if (files.length > 0) void addPhotos(files);
                  }}
                />
                <button
                  type="button"
                  className="nm-btn nm-btn--secondary nm-btn--sm proof-add"
                  disabled={progress !== null}
                  onClick={() => input.current?.click()}
                >
                  {t('Зураг нэмэх')}
                </button>
              </>
            )}
          </div>
          <div className="nm-field" role="group" aria-label={t('Гарын үсэг')}>
            <span className="nm-field__label">{t('Гарын үсэг')}</span>
            {signature ? (
              <div className="proof-sign">
                <img src={orderFileUrl(order.id, signature)} alt={t('Гарын үсэг')} />
                <button
                  type="button"
                  className="nm-btn nm-btn--ghost nm-btn--sm"
                  onClick={() => {
                    setSignature(null);
                  }}
                >
                  {t('Хасах')}
                </button>
              </div>
            ) : signing ? (
              <SignaturePad
                onChange={(get) => {
                  drawn.current = get;
                  setHasDrawn(get !== null);
                }}
              />
            ) : (
              <button
                type="button"
                className="nm-btn nm-btn--secondary nm-btn--sm proof-add"
                onClick={() => {
                  setSigning(true);
                }}
              >
                {t('Дэлгэц дээр зурах')}
              </button>
            )}
          </div>
          {mode === 'deliver' && (
            <div className="proof-when">
              <Field label={t('Хүргэсэн өдөр')}>
                {(id) => (
                  <input
                    id={id}
                    type="date"
                    className="nm-input nm-num"
                    max={opened.date}
                    value={when.date}
                    onChange={(e) => {
                      setWhen({ ...when, date: e.target.value });
                    }}
                  />
                )}
              </Field>
              <Field label={t('Цаг#мөч')}>
                {(id) => (
                  <input
                    id={id}
                    type="time"
                    className="nm-input nm-num"
                    value={when.time}
                    onChange={(e) => {
                      setWhen({ ...when, time: e.target.value });
                    }}
                  />
                )}
              </Field>
            </div>
          )}
          <Field label={t('Тэмдэглэл')} optional>
            {(id) => (
              <textarea
                id={id}
                className="nm-input geo__desc"
                rows={2}
                maxLength={1000}
                value={note}
                onChange={(e) => {
                  setNote(e.target.value);
                }}
              />
            )}
          </Field>
          {old && (
            <Field label={t('Яагаад засаж байна')} hint={t('Өмнөх хувилбар түүхэнд үлдэнэ')}>
              {(id) => (
                <input
                  id={id}
                  className="nm-input"
                  maxLength={500}
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value);
                  }}
                />
              )}
            </Field>
          )}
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
          <button type="submit" className="nm-btn nm-btn--primary" disabled={progress !== null || !ready}>
            {progress ?? (mode === 'deliver' ? t('Хүргэсэн') : t('Хадгалах'))}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
