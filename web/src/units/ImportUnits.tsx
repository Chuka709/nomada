'use client';
// Машин, төхөөрөмжийг Excel/CSV-ээс (M06, M08): файлыг хөтөч дээр уншиж, серверээр шалгуулж, мөр бүрийн дүн, төлбөрийн
// нэмэлтийг харуулсны дараа л бүртгэнэ. Бүртгэлтэй машиныг таньж дахин үүсгэхгүй тул файлыг дахин оруулж болно.
import { localeTag, t } from '@/i18n/t';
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
  created: t('Шинэ'),
  device_installed: t('Төхөөрөмж нэмнэ'),
  unchanged: t('Бүртгэлтэй'),
};
const VISIBLE = 300;
const num = (n: number): string => n.toLocaleString(localeTag());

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
    setWork(t('Уншиж байна…'));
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
          setWork(t('Шалгаж байна… {0}/{1}', num(n), num(total)));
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
    setWork(t('Оруулж байна… 0/{0}', num(bodies.length)));
    try {
      for (const chunk of chunks(bodies)) {
        const part = chunk.map((i) => bodies[i]).filter((b) => b !== undefined);
        const { results } = await sendUnits(part, false);
        results.forEach((r, k) => {
          if (r === 'created') sum.created += 1;
          if (r !== 'unchanged' && part[k]?.device) sum.devices += 1;
        });
        sent += part.length;
        setWork(t('Оруулж байна… {0}/{1}', num(sent), num(bodies.length)));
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
          <span className="nm-crumbs" aria-label={t('Зам#хуудас')}>
            <Link href="/units">{t('Машинууд')}</Link>
            <span aria-hidden="true">/</span>
          </span>{' '}
          {t('Файлаас оруулах')}
        </h1>
        {state && <div className="units-page__actions">{picker(t('Өөр файл'), false)}</div>}
      </div>

      {allowed === false ? (
        <div className="nm-notice nm-notice--warning units-page__msg" role="alert">
          <div>
            <div className="nm-notice__title">{t('Машин бүртгэх эрх танд алга')}</div>
            {t('Байгууллагынхаа админд хандана уу.')}
          </div>
        </div>
      ) : done ? (
        <section className="unit-import__start" role="status">
          <h2>{done.stopped === null ? t('Файл орлоо') : t('Дундаа зогслоо')}</h2>
          <p>{t('{0} машин бүртгэж, {1} төхөөрөмж суурилууллаа.', num(done.created), num(done.devices))}</p>
          {done.stopped !== null && (
            <p className="nm-field__error" role="alert">
              {t(
                '{0}. Үлдсэн {1} мөр ороогүй байж болзошгүй. Ижил файлаа дахин оруулна уу: бүртгэгдсэн машин давхардахгүй.',
                done.stopped,
                num(done.rest),
              )}
            </p>
          )}
          <div className="units-page__actions">
            <Link href="/units" className="nm-btn nm-btn--primary">
              {t('Машинууд руу очих')}
            </Link>
            {picker(t('Дахин файл оруулах'), false)}
          </div>
        </section>
      ) : !state ? (
        <section className="unit-import__start">
          <h2>{t('Олон машиныг нэг дор бүртгэх')}</h2>
          <p>
            {t(
              'Загварт машин бүрээ нэг мөрөнд бичээд, хадгалсан файлаа сонгоно. Шалгасан дүнг хараад дараа нь оруулна.',
            )}
          </p>
          <div className="units-page__actions">
            {picker(work ?? t('Файл сонгох'), true)}
            <a className="nm-btn nm-btn--secondary" href="/templates/nomada-units.xlsx" download>
              {t('Загвар татах')}
            </a>
          </div>
          {error && (
            <p className="nm-field__error" role="alert">
              {error}
            </p>
          )}
          <dl className="unit-import__help">
            <dt>{t('Заавал')}</dt>
            <dd>{t('«Нэр» эсвэл «Улсын дугаар». Бусад багана хоосон байж болно.')}</dd>
            <dt>{t('Төхөөрөмж')}</dt>
            <dd>{t('IMEI бичвэл төхөөрөмжийн загварыг хамт бичнэ. IMEI, ICCID баганыг «Text» хэлбэртэй байлгана.')}</dd>
            <dt>{t('Бүртгэлтэй машин')}</dt>
            <dd>
              {t(
                'Код, улсын дугаар, эсвэл нэрээр нь таньж дахин бүртгэхгүй. Мэдээллийг нь өөрчлөхгүй, төхөөрөмжгүй бол л төхөөрөмж нэмнэ.',
              )}
            </dd>
            <dt>{t('Файл')}</dt>
            <dd>{t('Excel (.xlsx) эсвэл CSV, 5,000 хүртэл мөр. Файл серверт хадгалагдахгүй.')}</dd>
          </dl>
        </section>
      ) : (
        <>
          <div className="unit-import__sum">
            <ul className="ord-sum">
              {created.length > 0 && <li>{t('{0} шинэ машин', num(created.length))}</li>}
              {devices > 0 && <li>{t('{0} төхөөрөмж', num(devices))}</li>}
              {known > 0 && <li>{t('{0} бүртгэлтэй, өөрчлөхгүй', num(known))}</li>}
              {bad.length > 0 && <li className="is-bad">{t('{0} алдаатай, орохгүй', num(bad.length))}</li>}
            </ul>
            <span className="nm-muted unit-import__file">{state.file}</span>
            {state.ignored.length > 0 && (
              <p className="nm-field__hint">{t('Танигдаагүй багана орохгүй: {0}', state.ignored.join(', '))}</p>
            )}
            {rows.length > VISIBLE && (
              <p className="nm-field__hint">
                {t('Нийт {0} мөрийн эхний {1}-г харуулав.', num(rows.length), num(VISIBLE))}
              </p>
            )}
            {over && (
              <p className="nm-field__error" role="alert">
                {t(
                  'Танай байгууллага {0} машин нэмж болно. Файлд {1} шинэ машин байна. Хязгаар нэмүүлэхээр Nomada-д хандах эсвэл мөрийг цөөлнө үү.',
                  num(state.left ?? 0),
                  num(created.length),
                )}
              </p>
            )}
          </div>
          <div className="units-page__table">
            <table className="nm-table" aria-label={t('Файлын мөрүүд')}>
              <thead>
                <tr>
                  <th scope="col" className="is-num">
                    {t('Мөр')}
                  </th>
                  <th scope="col">{t('Машин')}</th>
                  <th scope="col">{t('Дүн')}</th>
                  <th scope="col">{t('Төрөл')}</th>
                  <th scope="col">{t('Бүлэг')}</th>
                  <th scope="col">{t('Төхөөрөмж')}</th>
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
                    <td>{r.type || (r.result === 'created' ? t('Суудлын') : <span className="nm-muted">—</span>)}</td>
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
                  ? t(
                      'Нэмсэн сар бүтнээр бодогдоно{0}',
                      price ? t(': сард +{0}, НӨАТ-гүй', money(price * created.length)) : '',
                    )
                  : ready.length === 0
                    ? t('Оруулах шинэ зүйл алга')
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
              {ready.length > 0 ? t('{0} мөр оруулах', num(ready.length)) : t('Оруулах')}
            </button>
          </footer>
        </>
      )}
    </div>
  );
}
