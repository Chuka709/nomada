'use client';

// Тохиргоо → Дэлгэц: хэл, хэмжих нэгж, цагийн бүс; зөвхөн энэ хүний дэлгэц, мэдэгдэлд. Сонгомогц хадгалагдана.
import { type Language, LANGUAGE_NAME, LANGUAGES, parseLanguage, rememberLanguage, t } from '@/i18n/t';
import { useCallback, useEffect, useState } from 'react';
import { useSettingsErrors } from '@/notifications/use-settings-errors';
import { ListState } from '@/users/ListState';
import {
  browserZone,
  dateTime,
  isZone,
  MONGOLIA,
  offsetText,
  otherZones,
  rememberZones,
  zoneLabel,
  zoneName,
  zoneOffset,
} from '@/ui/zone';
import { rememberUnits, type Units } from '@/ui/units';
import { getPreferences, type Preferences, saveLanguage, saveTimezone, saveUnits } from './preferences-api';

const TICK_MS = 1_000;

export default function PreferencesSettings() {
  const { block, handle } = useSettingsErrors();
  const [mine, setMine] = useState<Preferences | null>(null);
  const [canChoose, setCanChoose] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; bad?: boolean } | null>(null);

  const load = useCallback(
    () =>
      getPreferences().then(
        (p) => {
          setMine(p);
          setCanChoose(p.canChooseLanguage);
          setFailed(null);
        },
        (err: unknown) => {
          setFailed(handle(err));
        },
      ),
    [handle],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const pickLanguage = async (want: Language) => {
    setBusy(true);
    setNotice(null);
    try {
      const p = await saveLanguage(want);
      setMine(p);
      // Хуудас шинэ хэлээр дахин ачаалагдана.
      rememberLanguage(p.language);
    } catch (err) {
      setNotice({ text: handle(err), bad: true });
    }
    setBusy(false);
  };
  const pickUnits = async (want: Units) => {
    setBusy(true);
    setNotice(null);
    try {
      const p = await saveUnits(want);
      rememberUnits({ distance: p.distance_unit, volume: p.volume_unit });
      setMine(p);
      setNotice({ text: t('Хадгаллаа') });
    } catch (err) {
      setNotice({ text: handle(err), bad: true });
    }
    setBusy(false);
  };
  const save = async (timezone: string | null) => {
    setBusy(true);
    setNotice(null);
    try {
      const p = await saveTimezone(timezone);
      rememberZones({ user: p.timezone, tenant: p.organization_timezone });
      setMine(p);
      setNotice({ text: t('Хадгаллаа') });
    } catch (err) {
      setNotice({ text: handle(err), bad: true });
    }
    setBusy(false);
  };

  return (
    <section className="settings-main nt" aria-labelledby="pf-title">
      <header className="settings-main__head">
        <div>
          <h1 id="pf-title">{t('Дэлгэцийн тохиргоо')}</h1>
          <p className="nm-muted">{t('Зөвхөн танд хамаарна. Бусад хэрэглэгчийн дэлгэц өөрчлөгдөхгүй.')}</p>
        </div>
      </header>
      <p className={`settings-main__notice${notice?.bad ? ' is-bad' : ''}`} role="status" aria-live="polite">
        {notice?.text}
      </p>
      {(block !== null || !mine) && (
        <ListState
          block={block}
          loading={failed === null}
          failed={failed === null ? null : { text: failed, forbidden: false }}
          forbidden=""
          retry={() => void load()}
        />
      )}
      {!block && mine && canChoose && (
        <div className="nt-card">
          <label className="nt-row">
            <span>
              {t('Хэл')}
              <span className="nm-muted nt-sub">{t('Зарим хэсэг орчуулагдаагүй байгаа тул монголоор харагдана')}</span>
            </span>
            <select
              className="nm-select pf-zone"
              value={mine.language}
              disabled={busy}
              onChange={(e) => {
                void pickLanguage(parseLanguage(e.target.value));
              }}
            >
              {LANGUAGES.map((l) => (
                <option key={l} value={l} lang={l}>
                  {LANGUAGE_NAME[l]}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {!block && mine && <UnitsCard mine={mine} busy={busy} onSave={(u) => void pickUnits(u)} />}
      {!block && mine && <Zone mine={mine} busy={busy} onSave={(z) => void save(z)} />}
    </section>
  );
}

function UnitsCard({ mine, busy, onSave }: { mine: Preferences; busy: boolean; onSave: (u: Units) => void }) {
  const now: Units = { distance: mine.distance_unit, volume: mine.volume_unit };
  return (
    <div className="nt-card">
      <h2>{t('Хэмжих нэгж#тохиргоо')}</h2>
      <p className="nm-muted">{t('Дэлгэц, таны гаргах тайлан, танд ирэх мэдэгдэлд үйлчилнэ')}</p>
      <label className="nt-row">
        <span>{t('Зай, хурд')}</span>
        <select
          className="nm-select pf-zone"
          value={now.distance}
          disabled={busy}
          onChange={(e) => {
            onSave({ ...now, distance: e.target.value === 'mi' ? 'mi' : 'km' });
          }}
        >
          <option value="km">{t('Километр, км/ц')}</option>
          <option value="mi">{t('Миль, миль/ц')}</option>
        </select>
      </label>
      <label className="nt-row">
        <span>
          {t('Түлшний хэмжээ')}
          <span className="nm-muted nt-sub">{t('Литрээр тохируулсан мэдрэгчид үйлчилнэ')}</span>
        </span>
        <select
          className="nm-select pf-zone"
          value={now.volume}
          disabled={busy}
          onChange={(e) => {
            onSave({ ...now, volume: e.target.value === 'gal' ? 'gal' : 'l' });
          }}
        >
          <option value="l">{t('Литр')}</option>
          <option value="gal">{t('Галлон (АНУ)')}</option>
        </select>
      </label>
    </div>
  );
}

function Zone({ mine, busy, onSave }: { mine: Preferences; busy: boolean; onSave: (tz: string | null) => void }) {
  const [now, setNow] = useState(() => Date.now());
  const [others] = useState(() => otherZones(Date.now()));
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, TICK_MS);
    return () => {
      clearInterval(timer);
    };
  }, []);

  const { timezone: tz, own_timezone: own, organization_timezone: org } = mine;
  const [local] = useState(browserZone);
  const same = (a: string, b: string): boolean => isZone(a) && isZone(b) && zoneOffset(now, a) === zoneOffset(now, b);
  // Хөтчийн жагсаалтад байхгүй нэр хадгалагдсан байж болно (хуучин нэршил).
  const extra = own !== null && !MONGOLIA.includes(own) && !others.includes(own) ? own : null;
  const clock = (z: string): string => (isZone(z) ? dateTime(now, z).slice(11, 16) : '–');

  return (
    <>
      <div className="nt-card">
        <label className="nt-row">
          <span>
            {t('Дэлгэцэд харагдах цаг')}
            <span className="nm-muted nt-sub">{t('Орон нутгийн салбар, өөр улсаас ажиллаж байгаа бол өөрчилнө')}</span>
          </span>
          <select
            className="nm-select pf-zone"
            value={own ?? ''}
            disabled={busy}
            onChange={(e) => {
              onSave(e.target.value || null);
            }}
          >
            <option value="">{t('Байгууллагынхаар: {0}', zoneLabel(org, now))}</option>
            <optgroup label={t('Монгол')}>
              {MONGOLIA.map((z) => (
                <option key={z} value={z}>
                  {zoneLabel(z, now)}
                </option>
              ))}
            </optgroup>
            <optgroup label={t('Бусад')}>
              {extra && <option value={extra}>{extra}</option>}
              {others.map((z) => (
                <option key={z} value={z}>
                  {offsetText(z, now)} {z.replaceAll('_', ' ')}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
        <dl className="pf-now">
          <div>
            <dt>{t('Таны цаг · {0}', zoneName(tz))}</dt>
            <dd className="nm-num">{clock(tz)}</dd>
          </div>
          {!same(tz, org) && (
            <div>
              <dt>{t('Байгууллагын цаг · {0}', zoneName(org))}</dt>
              <dd className="nm-num">{clock(org)}</dd>
            </div>
          )}
        </dl>
        {isZone(local) && !same(local, tz) && (
          <div className="nt-link pf-hint">
            <p>
              {t(
                'Энэ компьютер {0} цагаар ажиллаж байна, Nomada {1} цагаар харуулж байна.',
                zoneLabel(local, now),
                zoneName(tz),
              )}
            </p>
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm"
              disabled={busy}
              onClick={() => {
                onSave(local === org ? null : local);
              }}
            >
              {t('{0} цагаар харах', zoneName(local))}
            </button>
          </div>
        )}
      </div>
      <div className="nt-card">
        <h2>{t('Хаана үйлчлэх вэ')}</h2>
        <dl className="pf-where">
          <dt>{t('Таны цагаар')}</dt>
          <dd>
            {t('Газрын зураг, явсан зам, анхааруулга, мессеж, үйлдлийн бүртгэл, чимээгүй цаг, танд ирэх мэдэгдэл')}
          </dd>
          <dt>{t('Байгууллагын цагаар')}</dt>
          <dd>{t('Тайлан, захиалга, маршрут, чат. Хүн бүр нэг өдрөөр ажиллахын тулд солигдохгүй')}</dd>
        </dl>
      </div>
    </>
  );
}
