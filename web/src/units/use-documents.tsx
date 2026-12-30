'use client';
// Баримтын жагсаалт, хуудаслалт, засах ба устгах цонх: хоёр дэлгэцэд нийтлэг.
import { t } from '@/i18n/t';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { GeofencesError } from '@/geofences/geofence-api';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { Confirm } from '@/ui/dialogs';
import DocumentDialog, { type Editing } from './DocumentDialog';
import { deleteDocument, documentName, type Filter, listDocuments, type UnitDocument } from './documents-api';
import type { TenantBlock } from './load-states';

interface List {
  data: UnitDocument[];
  next: string | null;
}
export function useDocuments({ unit, state, kind, q, replaced }: Filter): {
  list: List | null;
  failed: { text: string; forbidden: boolean } | null;
  block: TenantBlock | null;
  /** Хадгалсан, устгасан бүрд нэмэгдэнэ. */
  version: number;
  reload: () => void;
  edit: (e: Editing) => void;
  more: ReactNode;
  dialogs: ReactNode;
} {
  const { block, handle } = useSettingsErrors();
  const [version, setVersion] = useState(0);
  const [list, setList] = useState<List | null>(null);
  const [failed, setFailed] = useState<{
    text: string;
    forbidden: boolean;
  } | null>(null);
  const [paging, setPaging] = useState({ busy: false, error: '' });
  const [editing, setEditing] = useState<Editing | null>(null);
  const [asking, setAsking] = useState<UnitDocument | null>(null);

  const page = useCallback(
    (after: string | null) => listDocuments({ unit, state, kind, q, replaced } as Filter, after),
    [unit, state, kind, q, replaced],
  );
  useEffect(() => {
    let cancelled = false;
    page(null).then(
      (p) => {
        if (cancelled) return;
        setList({ data: p.data, next: p.next_cursor });
        setFailed(null);
        setPaging({ busy: false, error: '' });
      },
      (err: unknown) => {
        if (!cancelled)
          setFailed({
            text: handle(err),
            forbidden: err instanceof GeofencesError && err.status === 403,
          });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [page, version, handle]);
  const reload = useCallback(() => {
    setVersion((n) => n + 1);
  }, []);
  const loadMore = async (from: List) => {
    setPaging({ busy: true, error: '' });
    try {
      const p = await page(from.next);
      setList((now) => (now === from ? { data: [...from.data, ...p.data], next: p.next_cursor } : now));
      setPaging({ busy: false, error: '' });
    } catch (err) {
      setPaging({ busy: false, error: handle(err) });
    }
  };

  return {
    list,
    failed,
    block,
    version,
    reload,
    edit: setEditing,
    more: list?.next != null && !failed && !block && (
      <div className="au-more units-page__msg">
        <button
          type="button"
          className="nm-btn nm-btn--secondary nm-btn--sm"
          disabled={paging.busy}
          onClick={() => void loadMore(list)}
        >
          {paging.busy ? t('Ачаалж байна…') : t('Дараагийнхыг харах')}
        </button>
        {paging.error !== '' && <span role="alert">{paging.error}</span>}
      </div>
    ),
    dialogs: (
      <>
        {editing && (
          <DocumentDialog
            editing={editing}
            onSaved={() => {
              setEditing(null);
              reload();
            }}
            onClose={(changed) => {
              setEditing(null);
              if (changed) reload();
            }}
            onDelete={(d) => {
              setEditing(null);
              setAsking(d);
              // Устгахаа болиход өмнө нь хадгалсан өөрчлөлт харагдана.
              reload();
            }}
            onError={handle}
          />
        )}
        {asking &&
          createPortal(
            <Confirm
              title={t('«{0}» устгах уу?', documentName(asking))}
              text={t(
                '{0} машины баримт, хавсаргасан файлын хамт устна. Буцаах боломжгүй.{1}',
                asking.unit.name,
                asking.state === 'expired' || asking.state === 'expiring'
                  ? t(' Сунгасан бол устгах шаардлагагүй: шинийг нэмэхэд энэ нь өөрөө солигдоно.')
                  : '',
              )}
              action={t('Устгах')}
              run={() => deleteDocument(asking.id)}
              onDone={() => {
                setAsking(null);
                reload();
              }}
              onClose={() => {
                setAsking(null);
              }}
              onError={handle}
            />,
            document.body,
          )}
      </>
    ),
  };
}
