'use client';
import { useEffect, useRef, useState } from 'react';
import { listOrders, OPEN, type Order } from '@/orders/orders-api';
import { shrink } from '@/places/photos-api';
import { Dialog } from '@/ui/dialogs';
import type { Outgoing } from './chat-api';
import { ACCEPT, IMAGES, toDocument } from './files';

const MAX = 2000;
/** Хязгаар ойртоход л тоог харуулна. */
const WARN = 1800;
/** Өөр яриа руу шилжээд буцахад бичиж байсан нь алга болохгүй. Хуудас хаахад арилна. */
const drafts = new Map<string, string>();

export default function Composer({
  driver,
  onSend,
  onError,
}: {
  driver: string;
  onSend: (m: Omit<Outgoing, 'id'>) => void;
  onError: (err: unknown) => string;
}) {
  const [text, setText] = useState(() => drafts.get(driver) ?? '');
  const [order, setOrder] = useState<Outgoing['order']>(null);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    drafts.set(driver, text);
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${String(Math.min(el.scrollHeight + 2, 160))}px`;
  }, [driver, text]);
  useEffect(() => {
    area.current?.focus();
  }, []);

  const send = () => {
    const body = text.trim();
    if (body === '' || body.length > MAX) return;
    onSend({ body, photo: null, file: null, order });
    setText('');
    setOrder(null);
    area.current?.focus();
  };
  const attach = async (files: readonly File[]) => {
    setError(null);
    try {
      for (const f of files) {
        const image = f.type !== '' && IMAGES.includes(f.type);
        onSend({ body: null, photo: image ? await shrink(f) : null, file: image ? null : toDocument(f), order });
      }
      setOrder(null);
    } catch (err) {
      setError(onError(err));
    }
  };
  const left = MAX - text.trim().length;
  return (
    <form
      className="chat__composer"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      {order && (
        <span className="chat-attached nm-num">
          Захиалга № {order.number}
          <button
            type="button"
            aria-label="Захиалгыг салгах"
            onClick={() => {
              setOrder(null);
            }}
          >
            ×
          </button>
        </span>
      )}
      {error && (
        <p className="nm-field__error" role="alert">
          {error}
        </p>
      )}
      <div className="chat__input">
        <textarea
          ref={area}
          className="nm-input"
          rows={1}
          placeholder="Мессеж бичих"
          aria-label="Мессеж"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
          }}
          onKeyDown={(e) => {
            // Гарын туслах (IME) үг бүтээж байхад дарсан Enter нь илгээх биш.
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
          onPaste={(e) => {
            const files = [...e.clipboardData.files];
            if (files.length === 0) return;
            e.preventDefault();
            void attach(files);
          }}
        />
        <input
          ref={file}
          type="file"
          accept={ACCEPT}
          multiple
          hidden
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = '';
            void attach(files);
          }}
        />
        <button type="button" className="nm-btn nm-btn--secondary" onClick={() => file.current?.click()}>
          Файл
        </button>
        <button
          type="button"
          className="nm-btn nm-btn--secondary"
          onClick={() => {
            setPicking(true);
          }}
        >
          Захиалга
        </button>
        <button type="submit" className="nm-btn nm-btn--primary" disabled={text.trim() === '' || left < 0}>
          Илгээх
        </button>
      </div>
      <p className="chat__hint nm-muted">
        {text.length > WARN ? (
          <span className={left < 0 ? 'chat__over nm-num' : 'nm-num'}>
            {left < 0 ? `${String(-left)} тэмдэгт илүү` : `${String(left)} тэмдэгт үлдсэн`}
          </span>
        ) : (
          'Enter — илгээх, Shift+Enter — шинэ мөр'
        )}
      </p>
      {picking && (
        <OrderPicker
          onError={onError}
          onClose={() => {
            setPicking(false);
          }}
          onPick={(o) => {
            setOrder({ id: o.id, number: o.number });
            setPicking(false);
          }}
        />
      )}
    </form>
  );
}

function OrderPicker({
  onPick,
  onClose,
  onError,
}: {
  onPick: (o: Order) => void;
  onClose: () => void;
  onError: (err: unknown) => string;
}) {
  const [q, setQ] = useState('');
  const [list, setList] = useState<Order[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(
      () => {
        // Хайгаагүй бол нээлттэй захиалгууд, хайвал бүгдээс.
        listOrders({ status: q.trim() === '' ? OPEN : null, q, missing: false }, null).then(
          (p) => {
            if (cancelled) return;
            setList(p.data.slice(0, 30));
            setError(null);
          },
          (err: unknown) => {
            if (!cancelled) setError(onError(err));
          },
        );
      },
      q === '' ? 0 : 300,
    );
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [q, onError]);
  return (
    <Dialog title="Захиалга хавсаргах" onClose={onClose}>
      <div className="nm-dialog__body">
        <input
          className="nm-input"
          type="search"
          placeholder="Дугаар, харилцагч, утас, хаяг"
          aria-label="Захиалга хайх"
          maxLength={200}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
          }}
        />
        {error ? (
          <p className="nm-field__error" role="alert">
            {error}
          </p>
        ) : !list ? (
          <p className="nm-muted">Ачаалж байна…</p>
        ) : list.length === 0 ? (
          <p className="nm-muted">Тохирох захиалга алга.</p>
        ) : (
          <ul className="chat-orders">
            {list.map((o) => (
              <li key={o.id}>
                <button
                  type="button"
                  onClick={() => {
                    onPick(o);
                  }}
                >
                  <b className="nm-num">№ {o.number}</b>
                  <span>
                    {o.customer && <>{o.customer} · </>}
                    {o.dropoff.address}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
