'use client';
// Сонгосон машинуудад шошго нэмэх, хасах (M06).
import { t as tr } from '@/i18n/t';
import { type SyntheticEvent, useId, useState } from 'react';
import { useModal } from '@/ui/use-modal';
import { TagInput } from './TagInput';
import { countTags, hasTag, type TagCount, tagKey } from './tags';
import { updateTags } from './tags-api';

export default function TagUnits({
  units,
  known,
  onClose,
  onDone,
}: {
  units: readonly { id: string; tags?: string[] | undefined }[];
  known: readonly TagCount[];
  onClose: () => void;
  onDone: () => void;
}) {
  const ref = useModal(onClose);
  const id = useId();
  const [add, setAdd] = useState<string[]>([]);
  const [remove, setRemove] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const current = countTags(units).filter((c) => !hasTag(add, c.tag));

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    if (busy) return;
    const gone = remove.filter((x) => !hasTag(add, x));
    if (add.length + gone.length === 0) {
      setError(tr('Нэмэх эсвэл хасах шошгоо сонгоно уу'));
      return;
    }
    setBusy(true);
    setError('');
    updateTags(
      units.map((u) => u.id),
      add,
      gone,
    ).then(onDone, (err: unknown) => {
      setError(err instanceof Error ? err.message : tr('Хадгалж чадсангүй'));
      setBusy(false);
    });
  };
  return (
    <dialog ref={ref} className="nm-dialog uf-dialog" aria-labelledby={`${id}-t`}>
      <form onSubmit={submit} noValidate>
        <div className="nm-dialog__body">
          <h2 className="nm-dialog__title" id={`${id}-t`}>
            {tr('{0} машины шошго', units.length)}
          </h2>
          <div className="uf-dialog__fields">
            <div className="nm-field">
              <label className="nm-field__label" htmlFor={`${id}-a`}>
                {tr('Бүгдэд нь нэмэх')}
              </label>
              <TagInput id={`${id}-a`} value={add} known={known} onChange={setAdd} />
            </div>
            {current.length > 0 && (
              <div className="nm-field" role="group" aria-labelledby={`${id}-r`}>
                <span className="nm-field__label" id={`${id}-r`}>
                  {tr('Хасах')}
                </span>
                <div className="tag-remove">
                  {current.map((c) => (
                    <label key={tagKey(c.tag)}>
                      <input
                        type="checkbox"
                        checked={remove.includes(c.tag)}
                        onChange={() => {
                          setRemove((r) => (r.includes(c.tag) ? r.filter((x) => x !== c.tag) : [...r, c.tag]));
                        }}
                      />
                      <span className="tag-remove__name">{c.tag}</span>
                      <span className="nm-muted">{tr('{0} машинд', c.units)}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>
          {error !== '' && (
            <p className="uf-dialog__error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="nm-dialog__footer">
          <button type="button" className="nm-btn nm-btn--secondary" onClick={onClose}>
            {tr('Болих')}
          </button>
          <button type="submit" className="nm-btn nm-btn--primary" disabled={busy}>
            {busy ? tr('Хадгалж байна…') : tr('Хадгалах')}
          </button>
        </div>
      </form>
    </dialog>
  );
}
