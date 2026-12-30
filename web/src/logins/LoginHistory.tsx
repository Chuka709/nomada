'use client';

// Тохиргоо → Нэвтрэлтийн түүх (M09): ажилтан, жолооч хэзээ, хаанаас нэвтэрсэн, амжилтгүй оролдлого. Зөвхөн уншина.
import { t } from '@/i18n/t';
import { useEffect, useState } from 'react';
import { dayTitle } from '@/audit/audit-text';
import { GeofencesError } from '@/geofences/geofence-api';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { userZone } from '@/ui/zone';
import { ListState } from '@/users/ListState';
import { listUsers, type User } from '@/users/users-api';
import {
  type Attempt,
  byDay,
  DAYS,
  deviceText,
  listLogins,
  type LoginEntry,
  type LoginFilter,
  resultText,
} from './logins-api';

const IDLE = { busy: false, error: '' };
interface List {
  data: LoginEntry[];
  next: string | null;
  tz: string;
  at: number;
}

export default function LoginHistory({ who }: { who: string }) {
  const { block, handle } = useSettingsErrors();
  const [filter, setFilter] = useState<LoginFilter>({ days: 30, who, result: '' });
  const [version, setVersion] = useState(0);
  const [list, setList] = useState<List | null>(null);
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [more, setMore] = useState<{ busy: boolean; error: string }>(IDLE);

  useEffect(() => {
    listUsers().then(setUsers, () => undefined); // Шүүлтийн жагсаалт: алдааг түүх өөрөө хэлнэ.
  }, []);
  useEffect(() => {
    let cancelled = false;
    listLogins(filter).then(
      (p) => {
        if (cancelled) return;
        setList({ data: p.data, next: p.next_cursor, tz: userZone(), at: Date.now() });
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

  const patch = (p: Partial<LoginFilter>) => {
    setFilter((f) => ({ ...f, ...p }));
  };
  // Жолоочийн хуудаснаас ирсэн: нэрийг нь түүхээс авна.
  const driver = who.startsWith('driver:') ? who : null;
  const driverName = list?.data.find((e) => `driver:${e.user.driver_id ?? ''}` === driver)?.user.name;
  const loadMore = async (from: List) => {
    setMore({ busy: true, error: '' });
    try {
      const p = await listLogins(filter, from.next);
      // Энэ хооронд шүүлт солигдсон бол хуучин хуудсыг залгахгүй.
      setList((now) => (now === from ? { ...from, data: [...from.data, ...p.data], next: p.next_cursor } : now));
      setMore(IDLE);
    } catch (err) {
      setMore({ busy: false, error: handle(err) });
    }
  };

  return (
    <section className="settings-main" aria-labelledby="lh-title">
      <header className="settings-main__head">
        <div>
          <h1 id="lh-title">{t('Нэвтрэлтийн түүх')}</h1>
          <p className="nm-muted">
            {t(
              'Ажилтан, жолооч хэзээ, хаанаас нэвтэрсэн, хэн нэвтрэх гэж оролдоод чадаагүй. 90 хоног хадгална. Жолоочийн апп нэг нэвтэрснээ удаан санадаг тул аппаа нээх бүрд бичигдэхгүй.',
            )}
          </p>
        </div>
      </header>
      {!block && !failed?.forbidden && (
        <div className="au-filters lh-filters" role="search">
          <select
            className="nm-select"
            aria-label={t('Хэн')}
            value={filter.who}
            onChange={(e) => {
              patch({ who: e.target.value });
            }}
          >
            <option value="">{t('Бүх хүн')}</option>
            <option value="kind:staff">{t('Бүх ажилтан')}</option>
            <option value="kind:driver">{t('Бүх жолооч')}</option>
            {driver && <option value={driver}>{driverName ?? t('Сонгосон жолооч')}</option>}
            <optgroup label={t('Ажилтан#олон')}>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.display_name || u.email}
                </option>
              ))}
            </optgroup>
          </select>
          <select
            className="nm-select"
            aria-label={t('Үр дүн')}
            value={filter.result}
            onChange={(e) => {
              patch({ result: e.target.value as LoginFilter['result'] });
            }}
          >
            <option value="">{t('Бүх оролдлого')}</option>
            <option value="success">{t('Нэвтэрсэн')}</option>
            <option value="failure">{t('Нэвтэрч чадаагүй')}</option>
          </select>
          <select
            className="nm-select"
            aria-label={t('Хугацаа')}
            value={filter.days}
            onChange={(e) => {
              patch({ days: DAYS.find((d) => String(d) === e.target.value) ?? 30 });
            }}
          >
            {DAYS.map((d) => (
              <option key={d} value={d}>
                {t('Сүүлийн {0} хоног', d)}
              </option>
            ))}
          </select>
        </div>
      )}
      <ListState
        block={block}
        loading={list === null}
        failed={failed}
        forbidden={t('Нэвтрэлтийн түүхийг байгууллагын эзэн харна')}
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
                {filter.who || filter.result
                  ? t('Шүүлтээ өөрчилж үзнэ үү.')
                  : t('Энэ хугацаанд хэн ч нэвтрээгүй байна.')}
              </p>
            </div>
          )}
          {byDay(list.data, list.tz).map((d) => (
            <section key={d.day} className="au-day" aria-label={dayTitle(d.day, list.tz, list.at)}>
              <h2>{dayTitle(d.day, list.tz, list.at)}</h2>
              <ol>
                {d.attempts.map((a) => (
                  <Row key={a.e.id} a={a} />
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

function Row({ a }: { a: Attempt }) {
  const { e } = a;
  const device = deviceText(e);
  return (
    <li className="au-item">
      <time className="nm-num" dateTime={e.at}>
        {a.time}
      </time>
      <div className="au-item__body">
        <p className="au-item__title">
          <span className="nm-strong">{e.user.name || e.user.email}</span>
          {e.user.driver_id && <span className="nm-tag">{t('Жолооч#нэг')}</span>}
          <span className={e.failure === null ? 'nm-muted' : 'lh-failed'}>{resultText(e)}</span>
        </p>
        {a.count > 1 && (
          <p className="nm-muted">{t('{0} удаа{1}', a.count, a.since !== a.time && t(', {0} цагаас хойш', a.since))}</p>
        )}
      </div>
      <div className="au-item__who">
        {device && <p>{device}</p>}
        {e.ip && <p className="nm-muted nm-num">IP {e.ip}</p>}
      </div>
    </li>
  );
}
