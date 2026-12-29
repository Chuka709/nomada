'use client';
// Нэг жолооч: зураг, холбоо барих, үнэмлэх, одоогийн машин, оноолтын түүх.
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { localTime } from '@/messages/messages-api';
import { phoneNumbers } from '@/places/places-api';
import { shrink } from '@/places/photos-api';
import { Confirm } from '@/ui/dialogs';
import { driverFields } from '@/units/unit-fields-api';
import { type FieldDef, formatCustom } from '@/units/units-list';
import { IfModule } from '@/shell/ModuleGate';
import AppAccess from './AppAccess';
import AssignDialog from './AssignDialog';
import { Avatar } from './Avatar';
import { assignedText } from './driver-form';
import {
  type Assignment,
  deleteDriver,
  type Driver,
  endAssignment,
  getDriver,
  listAssignments,
  removePhoto,
  saveDriver,
  setPhoto,
} from './drivers-api';
import { LicenceExpiry } from './Licence';

const at = (iso: string): string => localTime(iso).slice(0, 16);

export default function DriverDetail({
  id,
  version,
  canManage,
  canSeeLogins,
  onChanged,
  onDeleted,
  onEdit,
  onClose,
  onError,
}: {
  id: string;
  /** Өөрчлөгдвөл дахин ачаална. */
  version: number;
  canManage: boolean;
  canSeeLogins: boolean;
  onChanged: () => void;
  onDeleted: () => void;
  onEdit: (d: Driver) => void;
  onClose: () => void;
  onError: (err: unknown) => string;
}) {
  const [driver, setDriver] = useState<Driver | null>(null);
  const [history, setHistory] = useState<{ data: Assignment[]; next: string | null } | null>(null);
  const [defs, setDefs] = useState<FieldDef[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'assign' | 'archive' | 'delete' | null>(null);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let cancelled = false;
    Promise.all([getDriver(id), listAssignments({ driver: id })]).then(
      ([d, h]) => {
        if (cancelled) return;
        setDriver(d);
        setHistory({ data: h.data, next: h.next_cursor });
        setError(null);
      },
      (err: unknown) => {
        if (!cancelled) setError(onError(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [id, version, onError]);
  useEffect(() => {
    let cancelled = false;
    driverFields.list().then(
      (d) => {
        if (!cancelled) setDefs(d);
      },
      // Туслах мэдээлэл: бусад нь харагдана.
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const run = (work: Promise<unknown>, done?: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    work
      .then(
        () => {
          if (done) setNotice(done);
          onChanged();
        },
        (err: unknown) => {
          setError(onError(err));
        },
      )
      .finally(() => {
        setBusy(false);
      });
  };
  const closeDialog = () => {
    setDialog(null);
  };
  const active = driver?.status === 'active';
  const custom = driver ? defs.filter((d) => driver.custom_fields[d.key] !== undefined) : [];
  const facts = driver && {
    phone: driver.phone,
    licence: driver.licence_classes.length > 0 || driver.licence_number !== null || driver.licence_expires_on !== null,
  };

  return (
    <div className="geo__form">
      <header className="geo__head">
        <h2>{active || !driver ? 'Жолооч' : 'Ажлаас гарсан жолооч'}</h2>
        <div className="geo__headbtns">
          {driver && canManage && (
            <button
              type="button"
              className="nm-btn nm-btn--secondary nm-btn--sm"
              onClick={() => {
                onEdit(driver);
              }}
            >
              Засах
            </button>
          )}
          <button
            type="button"
            className="nm-btn nm-btn--ghost nm-btn--icon nm-btn--sm"
            aria-label="Хаах"
            onClick={onClose}
          >
            ✕
          </button>
        </div>
      </header>
      {error && (
        <p className="nm-field__error geo__pad" role="alert">
          {error}
        </p>
      )}
      {!driver || !facts ? (
        !error && (
          <p className="nm-muted geo__pad" role="status">
            Ачаалж байна…
          </p>
        )
      ) : (
        <div className="geo__fields">
          <div className="drv-head">
            <Avatar driver={driver} size="lg" />
            <div>
              <p className="drv-name">{driver.name}</p>
              {driver.group && <p className="nm-muted">{driver.group.name}</p>}
              <Link className="drv-link" href={`/chat?driver=${driver.id}`}>
                Чат нээх
              </Link>
              {canManage && (
                <div className="drv-photo">
                  <input
                    ref={file}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    hidden
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) run(shrink(f).then((jpeg) => setPhoto(driver.id, jpeg)));
                    }}
                  />
                  <button type="button" className="drv-link" disabled={busy} onClick={() => file.current?.click()}>
                    {driver.photo_id ? 'Зураг солих' : 'Зураг нэмэх'}
                  </button>
                  {driver.photo_id && (
                    <button
                      type="button"
                      className="drv-link"
                      disabled={busy}
                      onClick={() => {
                        run(removePhoto(driver.id));
                      }}
                    >
                      Арилгах
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
          <p className="drv-notice" role="status">
            {notice}
          </p>
          {active && (
            <section className="drv-unit" aria-label="Одоогийн машин">
              {driver.assignment ? (
                <>
                  <div>
                    <b>{driver.assignment.unit?.name ?? 'Өөр бүлгийн машин'}</b>
                    <small className="nm-muted nm-num">{at(driver.assignment.started_at)}-аас</small>
                  </div>
                  {canManage && driver.assignment.unit && (
                    <div className="drv-unit__btns">
                      <button
                        type="button"
                        className="nm-btn nm-btn--ghost nm-btn--sm"
                        disabled={busy}
                        onClick={() => {
                          if (driver.assignment) run(endAssignment(driver.assignment.id), 'Машинаас чөлөөлөгдлөө.');
                        }}
                      >
                        Чөлөөлөх
                      </button>
                      <button
                        type="button"
                        className="nm-btn nm-btn--secondary nm-btn--sm"
                        onClick={() => {
                          setDialog('assign');
                        }}
                      >
                        Солих
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <span className="nm-muted">Машин оноогоогүй</span>
                  {canManage && (
                    <button
                      type="button"
                      className="nm-btn nm-btn--primary nm-btn--sm"
                      onClick={() => {
                        setDialog('assign');
                      }}
                    >
                      Машин оноох
                    </button>
                  )}
                </>
              )}
            </section>
          )}
          <dl className="nm-dl">
            {facts.phone && (
              <>
                <dt>Утас</dt>
                <dd>
                  {phoneNumbers(facts.phone).map((p, i) => (
                    <span key={p.href}>
                      {i > 0 && ', '}
                      <a href={p.href}>{p.label}</a>
                    </span>
                  ))}
                </dd>
              </>
            )}
            {facts.licence && (
              <>
                <dt>Үнэмлэх</dt>
                <dd>{[driver.licence_classes.join(', '), driver.licence_number].filter(Boolean).join(' · ') || '—'}</dd>
              </>
            )}
            {driver.licence_expires_on && (
              <>
                <dt>Дуусах өдөр</dt>
                <dd>
                  <LicenceExpiry day={driver.licence_expires_on} withDate />
                </dd>
              </>
            )}
            {custom.map((d) => (
              <CustomRow key={d.key} label={d.label} value={formatCustom(d, driver.custom_fields[d.key])} />
            ))}
            {driver.external_id && <CustomRow label="Код" value={driver.external_id} />}
            {driver.note && (
              <>
                <dt>Тэмдэглэл</dt>
                <dd className="ord-text">{driver.note}</dd>
              </>
            )}
          </dl>
          {active && (
            <IfModule module="delivery">
              <AppAccess
                key={driver.id}
                driver={driver}
                canManage={canManage}
                canSeeLogins={canSeeLogins}
                onError={onError}
              />
            </IfModule>
          )}
          <section className="ord-sec">
            <h3>Жолоодсон машин</h3>
            {history?.data.length === 0 ? (
              <p className="nm-muted drv-none">Түүх алга</p>
            ) : (
              <ol className="ord-history">
                {history?.data.map((a) => (
                  <li key={a.id}>
                    <div>{a.unit.name}</div>
                    <small className="nm-muted nm-num">
                      {at(a.started_at)} – {a.ended_at ? at(a.ended_at) : 'одоо'}
                      {a.source === 'app' && ' · аппаас'}
                    </small>
                  </li>
                ))}
              </ol>
            )}
            {history?.next && (
              <button
                type="button"
                className="nm-btn nm-btn--ghost nm-btn--sm ord-add"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  const from = history;
                  listAssignments({ driver: id, after: history.next })
                    .then(
                      (p) => {
                        setHistory((cur) =>
                          cur === from ? { data: [...cur.data, ...p.data], next: p.next_cursor } : cur,
                        );
                      },
                      (err: unknown) => {
                        setError(onError(err));
                      },
                    )
                    .finally(() => {
                      setBusy(false);
                    });
                }}
              >
                Өмнөхийг харах
              </button>
            )}
          </section>
        </div>
      )}
      {driver && canManage && (
        <footer className="geo__foot">
          <button
            type="button"
            className="nm-btn nm-btn--ghost drv-delete"
            onClick={() => {
              setDialog('delete');
            }}
          >
            Бүрэн устгах
          </button>
          {active ? (
            <button
              type="button"
              className="nm-btn nm-btn--secondary"
              onClick={() => {
                setDialog('archive');
              }}
            >
              Ажлаас гарсан
            </button>
          ) : (
            <button
              type="button"
              className="nm-btn nm-btn--secondary"
              disabled={busy}
              onClick={() => {
                run(saveDriver(driver.id, { status: 'active' }), 'Идэвхтэй жолоочдод буцаалаа.');
              }}
            >
              Ажилд буцаах
            </button>
          )}
        </footer>
      )}
      {driver && dialog === 'assign' && (
        <AssignDialog
          driver={driver}
          onError={onError}
          onClose={closeDialog}
          onDone={(a) => {
            closeDialog();
            setNotice(assignedText(a));
            onChanged();
          }}
        />
      )}
      {driver && dialog === 'archive' && (
        <Confirm
          title={`${driver.name} ажлаас гарсан уу?`}
          text="Одоогийн машинаас чөлөөлөгдөж, жагсаалтаас нуугдана. Жолоодсон түүх үлдэнэ, дараа нь ажилд буцааж болно."
          action="Тийм, гарсан"
          run={() => saveDriver(driver.id, { status: 'archived' })}
          onError={onError}
          onClose={closeDialog}
          onDone={() => {
            closeDialog();
            onChanged();
          }}
        />
      )}
      {driver && dialog === 'delete' && (
        <Confirm
          title={`${driver.name}: бүрэн устгах уу?`}
          text="Хувийн мэдээлэл, зураг, жолоодсон түүх бүгд устна. Буцаах боломжгүй. Ажлаас гарсан хүнийг «Ажлаас гарсан» гэж тэмдэглэхэд хангалттай."
          action="Бүрэн устгах"
          run={() => deleteDriver(driver.id)}
          onError={onError}
          onClose={closeDialog}
          onDone={onDeleted}
        />
      )}
    </div>
  );
}

function CustomRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  );
}
