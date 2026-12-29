'use client';
import { useState } from 'react';
import { Field } from '@/ui/fields';
import { FormDialog } from '@/ui/FormDialog';
import { TextField } from '@/ui/TextField';
import { dateTime, userZone, zoneLabel } from '@/ui/zone';
import { type Kind, KIND_LABEL, KINDS } from './announcement-text';
import { type Announcement, saveAnnouncement, toContent } from './announcements-api';

const KIND_HINT: Record<Kind, string> = {
  release: 'Мэдээний хуудсанд гарна. Цэсэнд шинэ мэдээний тоо нэмэгдэнэ.',
  notice: 'Заасан хугацаа хүртэл бүх хуудасны дээд талд гарна. Хүн бүр уншаад нууж болно.',
  maintenance: 'Дуустал бүх хуудасны дээд талд цагтайгаа гарна. Засвар эхэлсний дараа нуух боломжгүй.',
};
const local = (iso: string | null): string =>
  iso ? dateTime(Date.parse(iso), userZone()).slice(0, 16).replace(' ', 'T') : '';

export function EditDialog({
  item,
  onClose,
  onDone,
}: {
  item: Announcement | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [id] = useState(() => item?.id ?? crypto.randomUUID());
  const [zone] = useState(() => zoneLabel(userZone(), Date.now()));
  const [form, setForm] = useState(() => ({
    kind: item?.kind ?? 'release',
    title: item?.title ?? '',
    body: item?.body ?? '',
    from: local(item?.work_from ?? null),
    until: local(item?.until ?? null),
  }));
  const time = (key: 'from' | 'until', label: string) => (
    <Field label={label} hint={zone}>
      {(fid) => (
        <input
          id={fid}
          className="nm-input nm-num"
          type="datetime-local"
          required
          value={form[key]}
          onChange={(e) => {
            setForm({ ...form, [key]: e.target.value });
          }}
        />
      )}
    </Field>
  );
  const visible = item?.state === 'live';
  return (
    <FormDialog
      title={item ? 'Зарлал засах' : 'Шинэ зарлал'}
      action={visible ? 'Засварыг хадгалах' : 'Ноорог хадгалах'}
      check={() => {
        const c = toContent(form, Date.now());
        return typeof c === 'string' ? c : null;
      }}
      submit={async () => {
        const c = toContent(form, Date.now());
        if (typeof c === 'string') return;
        await saveAnnouncement(id, c);
        onDone();
      }}
      onClose={onClose}
    >
      {visible && <p className="ad-effect">Нийтлэгдсэн тул засвар харилцагчдад шууд харагдана.</p>}
      <fieldset className="ad-choice ad-choice--row">
        <legend className="nm-field__label">Төрөл</legend>
        {KINDS.map((k) => (
          <label key={k}>
            <input
              type="radio"
              name="kind"
              checked={form.kind === k}
              onChange={() => {
                setForm({ ...form, kind: k });
              }}
            />
            <span>{KIND_LABEL[k]}</span>
          </label>
        ))}
      </fieldset>
      <p className="nm-muted ad-note">{KIND_HINT[form.kind]}</p>
      <TextField
        label="Гарчиг"
        max={120}
        value={form.title}
        onChange={(title) => {
          setForm({ ...form, title });
        }}
      />
      {form.kind !== 'release' && (
        <div className="ad-pair">
          {form.kind === 'maintenance' && time('from', 'Засвар эхлэх')}
          {time('until', form.kind === 'maintenance' ? 'Засвар дуусах' : 'Хэдийг хүртэл харуулах')}
        </div>
      )}
      <Field label="Бичвэр" hint="Хоосон мөр шинэ догол мөр болно. «- »-ээр эхэлсэн мөр жагсаалт болно.">
        {(fid) => (
          <textarea
            id={fid}
            className="nm-input ad-textarea"
            rows={6}
            required
            maxLength={5000}
            value={form.body}
            onChange={(e) => {
              setForm({ ...form, body: e.target.value });
            }}
          />
        )}
      </Field>
    </FormDialog>
  );
}
