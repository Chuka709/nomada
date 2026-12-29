'use client';
import { useState } from 'react';
import { Field } from '@/ui/fields';
import { FormDialog } from '@/ui/FormDialog';
import { inputMs, userZone, zoneLabel } from '@/ui/zone';
import { type Announcement, publishAnnouncement } from './announcements-api';

export function PublishDialog({
  item,
  onClose,
  onDone,
}: {
  item: Announcement;
  onClose: () => void;
  onDone: () => void;
}) {
  const [zone] = useState(() => zoneLabel(userZone(), Date.now()));
  const [later, setLater] = useState(false);
  const [at, setAt] = useState('');
  const ms = (): number => inputMs(at, userZone());
  return (
    <FormDialog
      title="Зарлал нийтлэх"
      action={later ? 'Товлох' : 'Нийтлэх'}
      check={() => {
        if (later && !(ms() > Date.now())) return 'Нийтлэх цаг ирээдүйд байна';
        const end = item.until ? Date.parse(item.until) : Infinity;
        return end <= (later ? ms() : Date.now()) ? 'Дуусах хугацаа нь нийтлэхээс өмнө байна. Эхлээд засна уу' : null;
      }}
      submit={async () => {
        await publishAnnouncement(item.id, later ? new Date(ms()).toISOString() : null);
        onDone();
      }}
      onClose={onClose}
    >
      <p className="ad-effect">«{item.title}» бүх харилцагчийн бүх хэрэглэгчид харагдана.</p>
      <fieldset className="ad-choice ad-choice--row">
        <legend className="nm-field__label">Хэзээ</legend>
        {[false, true].map((v) => (
          <label key={String(v)}>
            <input
              type="radio"
              name="when"
              checked={later === v}
              onChange={() => {
                setLater(v);
              }}
            />
            <span>{v ? 'Товлосон цагт' : 'Одоо'}</span>
          </label>
        ))}
      </fieldset>
      {later && (
        <Field label="Нийтлэх цаг" hint={zone}>
          {(id) => (
            <input
              id={id}
              className="nm-input nm-num"
              type="datetime-local"
              required
              value={at}
              onChange={(e) => {
                setAt(e.target.value);
              }}
            />
          )}
        </Field>
      )}
    </FormDialog>
  );
}
