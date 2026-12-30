'use client';

// Тохиргоо → API түлхүүр → Уншилтын бүртгэл (ADR-0047): аль түлхүүр, хэзээ, ямар машины, ямар хугацааны өгөгдөл авсан.
import { t } from '@/i18n/t';
import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import { dayTitle } from '@/audit/audit-text';
import { GeofencesError } from '@/geofences/geofence-api';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { dateTime, tenantZone } from '@/ui/zone';
import { type BriefUnit, listBriefUnits } from '@/units/groups-api';
import { ListState } from '@/users/ListState';
import { listApiKeys } from './api-keys-api';
import {
  byDay,
  KIND_LABEL,
  type KeyRead,
  listReads,
  listReadUnits,
  period,
  type ReadFilter,
  type ReadUnit,
} from './reads-api';
import { count } from './usage';

interface List {
  data: KeyRead[];
  next: string | null;
  at: number;
}
const IDLE = { busy: false, error: '' };
const unitText = (u: { name: string; plate_number?: string | null | undefined }): string =>
  u.plate_number && u.plate_number !== u.name ? `${u.name} · ${u.plate_number}` : u.name;

export default function KeyReads({ initialKey }: { initialKey: string }) {
  const { block, handle } = useSettingsErrors();
  const id = useId();
  const [filter, setFilter] = useState<ReadFilter>({ key: initialKey, kind: '', unit: '' });
  const [unitQuery, setUnitQuery] = useState('');
  const [version, setVersion] = useState(0);
  const [list, setList] = useState<List | null>(null);
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const [keys, setKeys] = useState<ReadonlyMap<string, string>>(new Map());
  const [units, setUnits] = useState<BriefUnit[]>([]);
  const [more, setMore] = useState(IDLE);

  useEffect(() => {
    // Шүүлтийн жагсаалтууд: алдааг бүртгэл өөрөө хэлнэ.
    listApiKeys().then(
      (all) => {
        setKeys((m) => new Map([...m, ...all.map((k) => [k.id, k.name] as const)]));
      },
      () => undefined,
    );
    listBriefUnits().then(setUnits, () => undefined);
  }, []);
  useEffect(() => {
    let cancelled = false;
    listReads(filter).then(
      (p) => {
        if (cancelled) return;
        setList({ data: p.data, next: p.next_cursor, at: Date.now() });
        setKeys((m) => withRevoked(m, p.data));
        setFailed(null);
        setMore(IDLE);
      },
      (err: unknown) => {
        if (!cancelled)
          setFailed({ text: handle(err), forbidden: err instanceof GeofencesError && err.status === 403 });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [filter, version, handle]);

  const patch = (p: Partial<ReadFilter>) => {
    setFilter((f) => ({ ...f, ...p }));
  };
  const findUnit = (text: string) => {
    setUnitQuery(text);
    const want = text.trim().toLowerCase();
    const u = units.find((x) => [unitText(x), x.name, x.plate_number].some((v) => v?.toLowerCase() === want));
    const unit = want === '' ? '' : u?.id;
    if (unit !== undefined && unit !== filter.unit) patch({ unit });
  };
  const loadMore = async (from: List) => {
    setMore({ busy: true, error: '' });
    try {
      const p = await listReads(filter, from.next);
      // Энэ хооронд шүүлт солигдсон бол хуучин хуудсыг залгахгүй.
      setList((now) => (now === from ? { ...from, data: [...from.data, ...p.data], next: p.next_cursor } : now));
      setKeys((m) => withRevoked(m, p.data));
      setMore(IDLE);
    } catch (err) {
      setMore({ busy: false, error: handle(err) });
    }
  };
  const tz = tenantZone();
  const filtered = filter.key !== '' || filter.kind !== '' || filter.unit !== '';

  return (
    <section className="settings-main" aria-labelledby={`${id}-title`}>
      <Link href="/settings/api-keys" className="nm-btn nm-btn--ghost nm-btn--sm sup__back">
        {t('← API түлхүүр')}
      </Link>
      <header className="settings-main__head">
        <div>
          <h1 id={`${id}-title`}>{t('Уншилтын бүртгэл')}</h1>
          <p className="nm-muted">
            {t(
              'Гадны систем түлхүүрээр ямар машины, ямар хугацааны өгөгдлийг хэзээ авсан. Цуцалсан түлхүүрийнх ч харагдана. Бичлэгийг 1 жил хадгална, засах, устгах боломжгүй.',
            )}
          </p>
        </div>
      </header>
      {!block && !failed?.forbidden && (
        <div className="au-filters lh-filters" role="search">
          <select
            className="nm-select"
            aria-label={t('Түлхүүр#нэг')}
            value={filter.key}
            onChange={(e) => {
              patch({ key: e.target.value });
            }}
          >
            <option value="">{t('Бүх түлхүүр')}</option>
            {filter.key !== '' && !keys.has(filter.key) && <option value={filter.key}>{t('Сонгосон түлхүүр')}</option>}
            {[...keys].map(([k, name]) => (
              <option key={k} value={k}>
                {name}
              </option>
            ))}
          </select>
          <select
            className="nm-select"
            aria-label={t('Өгөгдөл')}
            value={filter.kind}
            onChange={(e) => {
              patch({ kind: e.target.value });
            }}
          >
            <option value="">{t('Бүх өгөгдөл')}</option>
            {Object.entries(KIND_LABEL).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
          <div>
            <input
              type="search"
              className="nm-input"
              list={`${id}-units`}
              placeholder={t('Машинаар шүүх')}
              aria-label={t('Машинаар шүүх')}
              value={unitQuery}
              onChange={(e) => {
                findUnit(e.target.value);
              }}
              onBlur={() => {
                // Олдоогүй бичвэр үлдвэл жагсаалт шүүгдсэн мэт харагдана.
                const u = units.find((x) => x.id === filter.unit);
                setUnitQuery(u ? unitText(u) : '');
              }}
            />
            <datalist id={`${id}-units`}>
              {units.map((u) => (
                <option key={u.id} value={unitText(u)} />
              ))}
            </datalist>
          </div>
        </div>
      )}
      <ListState
        block={block}
        loading={list === null}
        failed={failed}
        forbidden={t('API түлхүүрийг байгууллагын эзэн удирдана')}
        retry={() => {
          setVersion((v) => v + 1);
        }}
      />
      {!block && !failed && list !== null && (
        <>
          {list.data.length === 0 && (
            <div className="nm-empty">
              <p className="nm-strong">{t('Бичлэг алга')}</p>
              <p className="nm-muted">
                {filtered ? t('Шүүлтээ өөрчилж үзнэ үү.') : t('Түлхүүрээр өгөгдөл уншаагүй байна.')}
              </p>
            </div>
          )}
          {byDay(list.data).map((d) => (
            <section key={d.day} className="au-day" aria-label={dayTitle(d.day, tz, list.at)}>
              <h2>{dayTitle(d.day, tz, list.at)}</h2>
              <ol>
                {d.reads.map((r) => (
                  <Entry key={r.id} r={r} tz={tz} onError={handle} />
                ))}
              </ol>
            </section>
          ))}
          {list.next !== null && (
            <div className="au-more">
              <button
                type="button"
                className="nm-btn nm-btn--secondary nm-btn--sm"
                disabled={more.busy}
                onClick={() => void loadMore(list)}
              >
                {more.busy ? t('Ачаалж байна…') : t('Өмнөхийг харах')}
              </button>
              {more.error !== '' && <span role="alert">{more.error}</span>}
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** Цуцалсан түлхүүр түлхүүрийн жагсаалтад байхгүй: бүртгэлд гарснаас нь нэмнэ. */
function withRevoked(m: ReadonlyMap<string, string>, reads: readonly KeyRead[]): ReadonlyMap<string, string> {
  const add = reads.filter((r) => r.api_key.revoked && !m.has(r.api_key.id));
  if (add.length === 0) return m;
  return new Map([...m, ...add.map((r) => [r.api_key.id, t('{0} (цуцалсан)', r.api_key.name)] as const)]);
}

function Entry({ r, tz, onError }: { r: KeyRead; tz: string; onError: (err: unknown) => string }) {
  const [open, setOpen] = useState(false);
  const hhmm = (at: string) => dateTime(Date.parse(at), tz).slice(11, 16);
  const [from, to] = [hhmm(r.first_at), hhmm(r.last_at)];
  const asked = period(r);
  const ips = r.ips.join(', ');
  return (
    <li className="au-item kr-item">
      <time className="nm-num" dateTime={r.first_at}>
        {from === to ? from : `${from}–${to}`}
      </time>
      <div className="au-item__body">
        <p className="au-item__title">
          <span className="nm-strong">{KIND_LABEL[r.kind] ?? r.kind}</span>
          {asked !== '' && <span className="nm-num">{asked}</span>}
        </p>
        <p className="nm-muted nm-num">
          {t('{0} хүсэлт', count(r.requests))} · {t('{0} бичлэг', count(r.records))} · {ips}
        </p>
        {r.unit_count > 0 && (
          <button
            type="button"
            className="au-all"
            aria-expanded={open}
            onClick={() => {
              setOpen(!open);
            }}
          >
            {open ? t('Машинуудыг нуух') : t('{0} машиныг харах', count(r.unit_count))}
          </button>
        )}
        {open && <Units id={r.id} onError={onError} />}
      </div>
      <p className="au-item__who">
        {r.api_key.name}
        {r.api_key.revoked && <span className="nm-muted ar-table__text">{t('Цуцалсан#түлхүүр')}</span>}
      </p>
    </li>
  );
}

function Units({ id, onError }: { id: string; onError: (err: unknown) => string }) {
  const [units, setUnits] = useState<ReadUnit[]>([]);
  // `undefined` — эхний хуудас, `null` — дууссан.
  const [next, setNext] = useState<string | null | undefined>(undefined);
  const [want, setWant] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    listReadUnits(id, want).then(
      (p) => {
        if (cancelled) return;
        setUnits((u) => (want === null ? p.data : [...u, ...p.data]));
        setNext(p.next_cursor);
        setError('');
      },
      (err: unknown) => {
        if (!cancelled) setError(onError(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [id, want, attempt, onError]);
  return (
    <div className="kr-units">
      <ul>
        {units.map((u) => (
          <li key={u.id}>{unitText(u)}</li>
        ))}
      </ul>
      {error !== '' ? (
        <p role="alert">
          {error}{' '}
          <button
            type="button"
            className="au-all"
            onClick={() => {
              setAttempt((n) => n + 1);
            }}
          >
            {t('Дахин оролдох')}
          </button>
        </p>
      ) : next === undefined || (next !== null && next === want) ? (
        <p className="nm-muted">{t('Ачаалж байна…')}</p>
      ) : (
        next !== null && (
          <button
            type="button"
            className="au-all"
            onClick={() => {
              setWant(next);
            }}
          >
            {t('Дараагийн машинууд')}
          </button>
        )
      )}
    </div>
  );
}
