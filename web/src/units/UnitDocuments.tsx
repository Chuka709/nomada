'use client';
// Машины хуудсан дахь «Баримт бичиг».
import { t } from '@/i18n/t';
import { useState } from 'react';
import { ListState } from '@/users/ListState';
import DocumentTable from './DocumentTable';
import { useDocuments } from './use-documents';

export default function UnitDocuments({ unit }: { unit: { id: string; name: string } }) {
  const [replaced, setReplaced] = useState(false);
  const d = useDocuments({ unit: unit.id, replaced });
  const ready = !d.block && !d.failed && d.list !== null;
  return (
    <div className="docs-unit">
      <ListState
        block={d.block}
        loading={d.list === null}
        failed={d.failed}
        forbidden={t('Баримтыг машин тохируулах эрхтэй хүн харна')}
        retry={d.reload}
      />
      {ready && d.list && d.list.data.length > 0 && (
        <div className="docs-unit__table">
          <DocumentTable docs={d.list.data} showUnit={false} onEdit={d.edit} />
        </div>
      )}
      {d.more}
      {ready && (
        <div className="docs-unit__foot">
          <button
            type="button"
            className="nm-btn nm-btn--secondary"
            onClick={() => {
              d.edit({ what: 'add', unit });
            }}
          >
            {t('Баримт нэмэх')}
          </button>
          <label className="drv-past">
            <input
              type="checkbox"
              className="nm-check"
              checked={replaced}
              onChange={(e) => {
                setReplaced(e.target.checked);
              }}
            />
            {t('Сунгагдсан хуучныг харуулах')}
          </label>
        </div>
      )}
      {d.dialogs}
    </div>
  );
}
