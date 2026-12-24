'use client';

// Тохиргоо → Цагийн бүс: зөвхөн энэ хүний дэлгэц, мэдэгдэлд. Сонгомогц хадгалагдана.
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
import { getPreferences, type Preferences, saveTimezone } from './preferences-api';

const TICK_MS = 1_000;

export default function PreferencesSettings() {
  const { block, handle } = useSettingsErrors();
  const [mine, setMine] = useState<Preferences | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; bad?: boolean } | null>(null);

  const load = useCallback(
    () =>
      getPreferences().then(
        (p) => {
          setMine(p);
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

  const save = async (timezone: string | null) => {
    setBusy(true);
    setNotice(null);
    try {
      const p = await saveTimezone(timezone);
      rememberZones({ user: p.timezone, tenant: p.organization_timezone });
      setMine(p);
      setNotice({ text: 'Хадгаллаа' });
    } catch (err) {
      setNotice({ text: handle(err), bad: true });
    }
    setBusy(false);
  };

  return (
    <section className="settings-main nt" aria-labelledby="pf-title">
      <header className="settings-main__head">
        <div>
          <h1 id="pf-title">Цагийн бүс</h1>
          <p className="nm-muted">Зөвхөн танд хамаарна. Бусад хэрэглэгчийн дэлгэц өөрчлөгдөхгүй.</p>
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
      {!block && mine && <Zone mine={mine} busy={busy} onSave={(z) => void save(z)} />}
    </section>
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
            Дэлгэцэд харагдах цаг
            <span className="nm-muted nt-sub">Орон нутгийн салбар, өөр улсаас ажиллаж байгаа бол өөрчилнө</span>
          </span>
          <select
            className="nm-select pf-zone"
            value={own ?? ''}
            disabled={busy}
            onChange={(e) => {
              onSave(e.target.value || null);
            }}
          >
            <option value="">Байгууллагынхаар: {zoneLabel(org, now)}</option>
            <optgroup label="Монгол">
              {MONGOLIA.map((z) => (
                <option key={z} value={z}>
                  {zoneLabel(z, now)}
                </option>
              ))}
            </optgroup>
            <optgroup label="Бусад">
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
            <dt>Таны цаг · {zoneName(tz)}</dt>
            <dd className="nm-num">{clock(tz)}</dd>
          </div>
          {!same(tz, org) && (
            <div>
              <dt>Байгууллагын цаг · {zoneName(org)}</dt>
              <dd className="nm-num">{clock(org)}</dd>
            </div>
          )}
        </dl>
        {isZone(local) && !same(local, tz) && (
          <div className="nt-link pf-hint">
            <p>
              Энэ компьютер {zoneLabel(local, now)} цагаар ажиллаж байна, Nomada {zoneName(tz)} цагаар харуулж байна.
            </p>
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm"
              disabled={busy}
              onClick={() => {
                onSave(local === org ? null : local);
              }}
            >
              {zoneName(local)} цагаар харах
            </button>
          </div>
        )}
      </div>
      <div className="nt-card">
        <h2>Хаана үйлчлэх вэ</h2>
        <dl className="pf-where">
          <dt>Таны цагаар</dt>
          <dd>Газрын зураг, явсан зам, анхааруулга, мессеж, үйлдлийн бүртгэл, чимээгүй цаг, танд ирэх мэдэгдэл</dd>
          <dt>Байгууллагын цагаар</dt>
          <dd>Тайлан, захиалга, маршрут, чат. Хүн бүр нэг өдрөөр ажиллахын тулд солигдохгүй</dd>
        </dl>
      </div>
    </>
  );
}
