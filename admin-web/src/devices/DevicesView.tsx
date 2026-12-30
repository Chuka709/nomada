'use client';
// Холбогдсон боловч бүртгэлгүй төхөөрөмж: аль харилцагчийн аль машинд хамаарахыг олж онооно.
import Link from 'next/link';
import { useCallback, useState } from 'react';
import { UnitPicker } from '@/jobs/UnitPicker';
import type { Unit } from '@/jobs/jobs-api';
import { useLoad } from '@/lib/use-load';
import { useCan } from '@/shell/staff';
import { listTenants } from '@/tenants/tenants-api';
import { Field } from '@/ui/fields';
import { FormDialog, ReasonField } from '@/ui/FormDialog';
import { Problem } from '@/ui/Problem';
import { whenText } from '@/ui/when';
import { assignDevice, DAYS, type Device, listDevices, MAX_ROWS } from './devices-api';

export function DevicesView() {
  const canAssign = useCan('unknown_devices.assign');
  const canSeeUndecoded = useCan('dlq.view');
  const [days, setDays] = useState<(typeof DAYS)[number]>(7);
  const load = useCallback(() => listDevices(days), [days]);
  const { data, error, reload } = useLoad(load);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Device | null>(null);
  const [notice, setNotice] = useState('');
  const now = new Date();
  const rows = data?.items.filter((d) => d.identifier.includes(q.trim()));

  return (
    <div className="ad-page">
      <header className="ad-head">
        <div>
          <h1>Танигдаагүй төхөөрөмж</h1>
          <p className="nm-muted">Серверт холбогдсон ч аль ч машинд бүртгэлгүй. Өгөгдлийг нь хүлээж авахгүй байна.</p>
        </div>
        <div className="ad-head__actions">
          {canSeeUndecoded && (
            <Link href="/devices/undecoded" className="nm-btn nm-btn--ghost">
              Задраагүй пакет
            </Link>
          )}
          <button type="button" className="nm-btn nm-btn--secondary" onClick={reload}>
            Шинэчлэх
          </button>
        </div>
      </header>
      <p className="ad-notice" role="status" aria-live="polite">
        {notice}
      </p>
      <div className="ad-filter">
        <input
          type="search"
          className="nm-input nm-num"
          placeholder="IMEI"
          aria-label="IMEI-ээр хайх"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
          }}
        />
        <div className="nm-segmented" role="group" aria-label="Хугацаа">
          {DAYS.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={days === d}
              onClick={() => {
                setDays(d);
              }}
            >
              {d === 1 ? 'Сүүлийн 24 цаг' : `${String(d)} хоног`}
            </button>
          ))}
        </div>
      </div>
      {error && <Problem text={error} onRetry={reload} />}
      {!data && !error && (
        <p className="nm-muted" role="status">
          Ачаалж байна…
        </p>
      )}
      {rows?.length === 0 && (
        <div className="nm-empty">
          <p>{data?.items.length === 0 ? 'Энэ хугацаанд танигдаагүй төхөөрөмж алга' : 'Ийм IMEI олдсонгүй'}</p>
        </div>
      )}
      {rows && rows.length > 0 && (
        <div className="ad-table">
          <table className="nm-table">
            <thead>
              <tr>
                <th>IMEI</th>
                <th>Протокол</th>
                <th>Сүүлд</th>
                <th>Анх</th>
                <th className="is-num">Оролдлого</th>
                <th>Хаяг</th>
                {canAssign && (
                  <th>
                    <span className="nm-sr">Үйлдэл</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.identifier}>
                  <td className={d.identifier ? 'nm-mono' : 'nm-muted'}>{d.identifier || 'Танигч илгээгээгүй'}</td>
                  <td>{d.protocol}</td>
                  <td className="nm-num">{whenText(d.last_seen, now)}</td>
                  <td className="nm-num nm-muted">{whenText(d.first_seen, now)}</td>
                  <td className="is-num">{d.attempts}</td>
                  <td className="nm-mono nm-muted">{d.last_address}</td>
                  {canAssign && (
                    <td className="is-num">
                      {d.identifier && (
                        <button
                          type="button"
                          className="nm-btn nm-btn--ghost nm-btn--sm"
                          aria-label={`Машинд оноох: ${d.identifier}`}
                          onClick={() => {
                            setNotice('');
                            setPicked(d);
                          }}
                        >
                          Машинд оноох
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && (data.truncated || data.items.length === MAX_ROWS) && (
        <p className="nm-muted">Хамгийн сүүлд холбогдсон нь л харагдаж байна. Хугацааг богиносгож шүүнэ үү.</p>
      )}
      {picked && (
        <AssignDialog
          device={picked}
          onClose={() => {
            setPicked(null);
          }}
          onDone={(unit) => {
            setPicked(null);
            setNotice(`${picked.identifier}: ${unit} машинд онооллоо. Дараагийн холболтоос өгөгдөл орно`);
            reload();
          }}
        />
      )}
    </div>
  );
}

function AssignDialog({
  device,
  onClose,
  onDone,
}: {
  device: Device;
  onClose: () => void;
  onDone: (unit: string) => void;
}) {
  const { data: tenants, error } = useLoad(listTenants);
  const [tenant, setTenant] = useState('');
  const [units, setUnits] = useState<Unit[]>([]);
  const [reason, setReason] = useState('');
  return (
    <FormDialog
      title="Машинд оноох"
      action="Оноох"
      onClose={onClose}
      check={() => (units.length === 0 ? 'Машин сонгоно уу' : null)}
      submit={async () => {
        const [unit] = units;
        if (!unit) return;
        await assignDevice(device.identifier, {
          tenant_id: tenant,
          unit_id: unit.id,
          protocol: device.protocol,
          reason,
        });
        onDone(unit.name);
      }}
    >
      <p>
        <span className="nm-mono">{device.identifier}</span>, {device.protocol}
      </p>
      <Field label="Харилцагч" error={error ?? undefined}>
        {(id) => (
          <select
            id={id}
            className="nm-select"
            required
            value={tenant}
            onChange={(e) => {
              setTenant(e.target.value);
              setUnits([]);
            }}
          >
            <option value="">{tenants ? 'Сонгоно уу' : 'Ачаалж байна…'}</option>
            {tenants?.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      {tenant && <UnitPicker key={tenant} tenant={tenant} value={units} onChange={setUnits} max={1} single />}
      <ReasonField value={reason} onChange={setReason} />
    </FormDialog>
  );
}
