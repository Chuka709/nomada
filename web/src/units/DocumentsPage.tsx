'use client';
// Бүх машины баримт (M06): эрт дуусах нь эхэндээ. Сануулгын и-мэйл энэ хуудас руу холбоно.
import { t as tr } from '@/i18n/t';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ListState } from '@/users/ListState';
import DocumentTable from './DocumentTable';
import { DOCUMENT_KIND, getSummary, KINDS, type Kind, type Summary } from './documents-api';
import { useDocuments } from './use-documents';

const FILTERS = [
  ['', tr('Бүгд')],
  ['expired', tr('Хугацаа хэтэрсэн')],
  ['expiring', tr('30 хоногт дуусах')],
] as const;

export default function DocumentsPage() {
  const [state, setState] = useState<(typeof FILTERS)[number][0]>('');
  const [kind, setKind] = useState<Kind | ''>('');
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [counts, setCounts] = useState<Summary | null>(null);
  const d = useDocuments({ state, kind, q });
  const { version } = d;

  useEffect(() => {
    const t = setTimeout(() => {
      setQ(typed);
    }, 300);
    return () => {
      clearTimeout(t);
    };
  }, [typed]);
  useEffect(() => {
    let cancelled = false;
    // Тоо нь туслах мэдээлэл: алдааг нь жагсаалт өөрөө хэлнэ.
    getSummary().then(
      (s) => {
        if (!cancelled) setCounts(s);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [version]);

  const ready = !d.block && !d.failed && d.list !== null;
  const filtered = state !== '' || kind !== '' || q.trim() !== '';
  return (
    <div className="units-page">
      <div className="nm-pagehead">
        <h1>
          <span className="nm-crumbs" aria-label={tr('Зам#хуудас')}>
            <Link href="/units">{tr('Машинууд')}</Link>
            <span aria-hidden="true">/</span>
          </span>{' '}
          {tr('Баримт бичиг')}
        </h1>
        {ready && (
          <button
            type="button"
            className="nm-btn nm-btn--primary"
            onClick={() => {
              d.edit({ what: 'add', unit: null });
            }}
          >
            {tr('Баримт нэмэх')}
          </button>
        )}
      </div>
      <div className="nm-toolbar">
        <div className="nm-segmented" role="group" aria-label={tr('Хугацаагаар шүүх')}>
          {FILTERS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={state === key}
              onClick={() => {
                setState(key);
              }}
            >
              {label}
              {key !== '' && counts && <span className="nm-count">{counts[key]}</span>}
            </button>
          ))}
        </div>
        <select
          className="nm-select docs-page__kind"
          aria-label={tr('Төрлөөр шүүх')}
          value={kind}
          onChange={(e) => {
            setKind(KINDS.find((k) => k === e.target.value) ?? '');
          }}
        >
          <option value="">{tr('Бүх төрөл')}</option>
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {DOCUMENT_KIND[k]}
            </option>
          ))}
        </select>
        <input
          className="nm-input ar-units__search"
          type="search"
          placeholder={tr('Машин, баримтын дугаар')}
          aria-label={tr('Баримт хайх')}
          maxLength={100}
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
          }}
        />
      </div>
      <div className="units-page__table">
        <div className="units-page__msg">
          <ListState
            block={d.block}
            loading={d.list === null}
            failed={d.failed}
            forbidden={tr('Баримтыг машин тохируулах эрхтэй хүн харна')}
            retry={d.reload}
          />
          {ready && d.list?.data.length === 0 && (
            <p className="nm-muted">
              {!filtered
                ? tr(
                    'Баримт алга. Даатгал, техникийн үзлэгийн хугацааг оруулбал 30, 7 хоногийн өмнө болон хэтрэхэд и-мэйлээр сануулна.',
                  )
                : state === 'expired' && kind === '' && q.trim() === ''
                  ? tr('Хугацаа хэтэрсэн баримт алга.')
                  : tr('Тохирох баримт алга.')}
            </p>
          )}
        </div>
        {ready && d.list && d.list.data.length > 0 && <DocumentTable docs={d.list.data} showUnit onEdit={d.edit} />}
        {d.more}
      </div>
      {d.dialogs}
    </div>
  );
}
