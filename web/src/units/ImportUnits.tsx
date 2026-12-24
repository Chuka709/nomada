'use client';
// Машин, төхөөрөмжийг Excel/CSV-ээс (M06, M08): файлыг хөтөч дээр уншиж, серверээр шалгуулж, мөр бүрийн дүн, төлбөрийн
// нэмэлтийг харуулсны дараа л бүртгэнэ. Бүртгэлтэй машиныг таньж дахин үүсгэхгүй тул файлыг дахин оруулж болно.
import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import { getBilling, perUnit } from '@/billing/billing-api';
import { money } from '@/billing/module-text';
import { BatchRejected } from '@/geofences/geofence-api';
import { chunks } from '@/geofences/import-file';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { readSheet, SheetError } from '@/orders/sheet';
import { TenantBlockedNotice } from '@/shell/TenantBlockedNotice';
import { toLogin } from '@/shell/to-login';
import { checkRows, sentence } from '@/ui/check-rows';
import { GroupsError, listGroups } from './groups-api';
import { listDeviceModels, sendUnits, type UnitResult } from './import-api';
import { toUnits, type UnitImportRow } from './import-rows';
import { FieldsError, unitFields } from './unit-fields-api';
import { canConfigureUnits } from './unit-form';

type Checked = UnitImportRow & { result: UnitResult | null };
interface State {
  file: string;
  rows: Checked[];
  ignored: string[];
  /** Нэмж болох машины тоо; шалгах мөргүй бол `null`. */
  left: number | null;
}
interface Done {
  created: number;
  devices: number;
  stopped: string | null;
  rest: number;
}
const RESULT: Record<UnitResult, string> = {
  created: 'Шинэ',
  device_installed: 'Төхөөрөмж нэмнэ',
  unchanged: 'Бүртгэлтэй',
};
const VISIBLE = 300;
const num = (n: number): string => n.toLocaleString('mn-MN');

export default function ImportUnits() {
  const id = useId();
  const { block, handle } = useSettingsErrors();
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [price, setPrice] = useState<number | null>(null);
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [work, setWork] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);

  useEffect(() => {
    let gone = false;
    void canConfigureUnits().then((ok) => {
      if (!gone) setAllowed(ok);
    });
    // Төлбөр харах эрхгүй бол зөвхөн дүрмийг хэлнэ.
    getBilling().then(
      (o) => {
        if (!gone) setPrice(perUnit(o));
      },
      () => undefined,
    );
    return () => {
      gone = true;
    };
  }, []);

  const messageOf = (err: unknown): string => {
    if (err instanceof SheetError) return err.message;
    if (err instanceof GroupsError || err instanceof FieldsError) {
      if (err.status === 401) toLogin();
      return err.message;
    }
    return handle(err);
  };

  const read = async (f: File): Promise<void> => {
    setState(null);
    setError(null);
    setDone(null);
    setWork('Уншиж байна…');
    try {
      const [sheet, defs, groups, models] = await Promise.all([
        readSheet(f),
        unitFields.list(),
        listGroups(),
        listDeviceModels(),
      ]);
      const parsed = toUnits(sheet, { defs, groups, models });
      const total = parsed.rows.filter((r) => r.body).length;
      let left: number | null = null;
      const rows = await checkRows(
        parsed.rows,
        async (items) => {
          const r = await sendUnits(items, true);
          left = r.unitsLeft;
          return r.results;
        },
        (n) => {
          setWork(`Шалгаж байна… ${num(n)}/${num(total)}`);
        },
      );
      setState({ file: f.name, rows, ignored: parsed.ignored, left });
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setWork(null);
    }
  };

  const rows = state?.rows ?? [];
  const bad = rows.filter((r) => !r.body);
  const ready = rows.filter((r) => r.result === 'created' || r.result === 'device_installed');
  const created = ready.filter((r) => r.result === 'created');
  const devices = ready.filter((r) => r.body?.device).length;
  const known = rows.filter((r) => r.result === 'unchanged').length;
  const over = state?.left != null && created.length > state.left;
  // Засах зүйл нь эхэнд, өөрчлөгдөхгүй нь төгсгөлд.
  const shown = [...bad, ...ready, ...rows.filter((r) => r.result === 'unchanged')].slice(0, VISIBLE);

  const submit = async (): Promise<void> => {
    const bodies = ready.map((r) => r.body).filter((b) => b !== null);
    const sum: Done = { created: 0, devices: 0, stopped: null, rest: 0 };
    let sent = 0;
    setWork(`Оруулж байна… 0/${num(bodies.length)}`);
    try {
      for (const chunk of chunks(bodies)) {
        const part = chunk.map((i) => bodies[i]).filter((b) => b !== undefined);
        const { results } = await sendUnits(part, false);
        results.forEach((r, k) => {
          if (r === 'created') sum.created += 1;
          if (r !== 'unchanged' && part[k]?.device) sum.devices += 1;
        });
        sent += part.length;
        setWork(`Оруулж байна… ${num(sent)}/${num(bodies.length)}`);
      }
    } catch (err) {
      sum.stopped = err instanceof BatchRejected ? sentence(err.rows[0]?.message ?? err.message) : messageOf(err);
      sum.rest = bodies.length - sent;
    }
    setWork(null);
    setDone(sum);
    setState(null);
  };

  if (block) return <TenantBlockedNotice block={block} />;

  const picker = (label: string, primary: boolean) => (
    <>
      <input
        id={`${id}-file`}
        type="file"
        className="geo-import__file"
        accept=".xlsx,.csv"
        disabled={work !== null}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void read(f);
        }}
      />
      <label className="geo-import__pick" htmlFor={`${id}-file`}>
        <span className={`nm-btn nm-btn--${primary ? 'primary' : 'secondary'}`}>{label}</span>
      </label>
    </>
  );

  return (
    <div className="units-page unit-import">
      <div className="nm-pagehead">
        <h1>
          <span className="nm-crumbs" aria-label="Зам">
            <Link href="/units">Машинууд</Link>
            <span aria-hidden="true">/</span>
          </span>{' '}
          Файлаас оруулах
        </h1>
        {state && <div className="units-page__actions">{picker('Өөр файл', false)}</div>}
      </div>

      {allowed === false ? (
        <div className="nm-notice nm-notice--warning units-page__msg" role="alert">
          <div>
            <div className="nm-notice__title">Машин бүртгэх эрх танд алга</div>
            Байгууллагынхаа админд хандана уу.
          </div>
        </div>
      ) : done ? (
        <section className="unit-import__start" role="status">
          <h2>{done.stopped === null ? 'Файл орлоо' : 'Дундаа зогслоо'}</h2>
          <p>
            {num(done.created)} машин бүртгэж, {num(done.devices)} төхөөрөмж суурилууллаа.
          </p>
          {done.stopped !== null && (
            <p className="nm-field__error" role="alert">
              {done.stopped}. Үлдсэн {num(done.rest)} мөр ороогүй байж болзошгүй. Ижил файлаа дахин оруулна уу:
              бүртгэгдсэн машин давхардахгүй.
            </p>
          )}
          <div className="units-page__actions">
            <Link href="/units" className="nm-btn nm-btn--primary">
              Машинууд руу очих
            </Link>
            {picker('Дахин файл оруулах', false)}
          </div>
        </section>
      ) : !state ? (
        <section className="unit-import__start">
          <h2>Олон машиныг нэг дор бүртгэх</h2>
          <p>Загварт машин бүрээ нэг мөрөнд бичээд, хадгалсан файлаа сонгоно. Шалгасан дүнг хараад дараа нь оруулна.</p>
          <div className="units-page__actions">
            {picker(work ?? 'Файл сонгох', true)}
            <a className="nm-btn nm-btn--secondary" href="/templates/nomada-units.xlsx" download>
              Загвар татах
            </a>
          </div>
          {error && (
            <p className="nm-field__error" role="alert">
              {error}
            </p>
          )}
          <dl className="unit-import__help">
            <dt>Заавал</dt>
            <dd>«Нэр» эсвэл «Улсын дугаар». Бусад багана хоосон байж болно.</dd>
            <dt>Төхөөрөмж</dt>
            <dd>IMEI бичвэл төхөөрөмжийн загварыг хамт бичнэ. IMEI, ICCID баганыг «Text» хэлбэртэй байлгана.</dd>
            <dt>Бүртгэлтэй машин</dt>
            <dd>
              Код, улсын дугаар, эсвэл нэрээр нь таньж дахин бүртгэхгүй. Мэдээллийг нь өөрчлөхгүй, төхөөрөмжгүй бол л
              төхөөрөмж нэмнэ.
            </dd>
            <dt>Файл</dt>
            <dd>Excel (.xlsx) эсвэл CSV, 5,000 хүртэл мөр. Файл серверт хадгалагдахгүй.</dd>
          </dl>
        </section>
      ) : (
        <>
          <div className="unit-import__sum">
            <ul className="ord-sum">
              {created.length > 0 && <li>{num(created.length)} шинэ машин</li>}
              {devices > 0 && <li>{num(devices)} төхөөрөмж</li>}
              {known > 0 && <li>{num(known)} бүртгэлтэй, өөрчлөхгүй</li>}
              {bad.length > 0 && <li className="is-bad">{num(bad.length)} алдаатай, орохгүй</li>}
            </ul>
            <span className="nm-muted unit-import__file">{state.file}</span>
            {state.ignored.length > 0 && (
              <p className="nm-field__hint">Танигдаагүй багана орохгүй: {state.ignored.join(', ')}</p>
            )}
            {rows.length > VISIBLE && (
              <p className="nm-field__hint">
                Нийт {num(rows.length)} мөрийн эхний {num(VISIBLE)}-г харуулав.
              </p>
            )}
            {over && (
              <p className="nm-field__error" role="alert">
                Танай байгууллага {num(state.left ?? 0)} машин нэмж болно. Файлд {num(created.length)} шинэ машин байна.
                Хязгаар нэмүүлэхээр Nomada-д хандах эсвэл мөрийг цөөлнө үү.
              </p>
            )}
          </div>
          <div className="units-page__table">
            <table className="nm-table" aria-label="Файлын мөрүүд">
              <thead>
                <tr>
                  <th scope="col" className="is-num">
                    Мөр
                  </th>
                  <th scope="col">Машин</th>
                  <th scope="col">Дүн</th>
                  <th scope="col">Төрөл</th>
                  <th scope="col">Бүлэг</th>
                  <th scope="col">Төхөөрөмж</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.n}>
                    <td className="is-num nm-muted">{r.n}</td>
                    <td>
                      <span className="nm-cellmain">
                        <span>
                          {r.name}
                          {r.plate && r.plate !== r.name && <small className="nm-num">{r.plate}</small>}
                        </span>
                      </span>
                    </td>
                    <td className="unit-import__result">
                      {r.errors.map((m) => (
                        <div key={m} className="nm-field__error">
                          {m}
                        </div>
                      ))}
                      {r.result && (
                        <span className={r.result === 'unchanged' ? 'nm-muted' : undefined}>{RESULT[r.result]}</span>
                      )}
                    </td>
                    <td>{r.type || (r.result === 'created' ? 'Суудлын' : <span className="nm-muted">—</span>)}</td>
                    <td>{r.groups || <span className="nm-muted">—</span>}</td>
                    <td>
                      {r.imei ? (
                        <span className="nm-cellmain">
                          <span>
                            <span className="nm-num">{r.imei}</span>
                            <small>{r.deviceModel}</small>
                          </span>
                        </span>
                      ) : (
                        <span className="nm-muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <footer className="unit-import__foot">
            <span role="status">
              {work ??
                (created.length > 0
                  ? `Нэмсэн сар бүтнээр бодогдоно${price ? `: сард +${money(price * created.length)}, НӨАТ-гүй` : ''}`
                  : ready.length === 0
                    ? 'Оруулах шинэ зүйл алга'
                    : '')}
            </span>
            <button
              type="button"
              className="nm-btn nm-btn--primary nm-num"
              disabled={work !== null || over || ready.length === 0}
              onClick={() => {
                void submit();
              }}
            >
              {ready.length > 0 ? `${num(ready.length)} мөр оруулах` : 'Оруулах'}
            </button>
          </footer>
        </>
      )}
    </div>
  );
}
