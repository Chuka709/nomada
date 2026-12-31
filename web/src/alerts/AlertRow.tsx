'use client';
// Жагсаалтын нэг мөр: нэг машины нэг дүрмийн нэг өдрийн анхааруулгууд. Олон бол дэлгэж, бүгдийг нь цагаар нь харна.
import { t } from '@/i18n/t';
import { useCallback, useEffect, useState } from 'react';
import { type Address, addressKey, addressText } from '@/addresses/addresses-api';
import { useAddresses } from '@/addresses/use-addresses';
import { UnitBadge } from '@/ui/UnitBadge';
import { defaultIcon } from '@/units/unit-info';
import { lengthText, sensorsText, speedText, whenText } from './alert-list';
import type { AlertGroup } from './alert-groups-api';
import type { Alert } from './alerts-api';
import { SEVERITY_LABEL } from './rule-form';

const facts = (a: Alert): string =>
  [
    !a.message && sensorsText(a),
    !a.route_id && lengthText(a),
    speedText(a),
    a.recomputed ? t('дахин тооцсон') : a.late ? t('хожуу мэдсэн') : '',
  ]
    .filter(Boolean)
    .join(' · ');
const place = (a: Alert, found: ReadonlyMap<string, Address>): string | null =>
  a.location && addressText(found.get(addressKey(a.location)));

export function AlertRow({
  group,
  places,
  selected,
  now,
  canAct,
  checked,
  onCheck,
  onOpen,
  loadMembers,
}: {
  group: AlertGroup;
  places: ReadonlyMap<string, Address>;
  selected: string | null;
  now: Date;
  canAct: boolean;
  checked: boolean;
  onCheck: (on: boolean) => void;
  onOpen: (id: string) => void;
  loadMembers: (g: AlertGroup) => Promise<Alert[]>;
}) {
  const [open, setOpen] = useState(false);
  const a = group.latest;
  const many = group.count > 1;
  return (
    <li className={group.new_count === 0 ? 'is-read' : undefined} data-current={a.id === selected}>
      <div className="al-line">
        {canAct &&
          (group.new_count > 0 ? (
            <input
              type="checkbox"
              className="nm-check"
              aria-label={t('{0}, {1} сонгох', a.rule_name, a.unit.name)}
              checked={checked}
              onChange={(e) => {
                onCheck(e.target.checked);
              }}
            />
          ) : (
            <span />
          ))}
        <button
          type="button"
          className="al-row"
          aria-current={a.id === selected ? 'true' : undefined}
          onClick={() => {
            onOpen(a.id);
          }}
        >
          <span className={`al-bar is-${a.severity}`}>
            <span className="nm-sr">{SEVERITY_LABEL[a.severity]}:</span>
          </span>
          <span className="al-item">
            <span className="al-item__title">
              {a.rule_name}
              {many && <span className="al-times nm-num">{t('{0} удаа#анхааруулга', String(group.count))}</span>}
            </span>
            <span className="al-item__who">
              <UnitBadge icon={a.unit.icon ?? defaultIcon(a.unit.type)} color={a.unit.color} size="sm" />
              {a.unit.name}
            </span>
            {a.message && <span className="nm-num">{a.message}</span>}
            <span className="nm-muted nm-num">{facts(a)}</span>
            <span className="nm-muted">{place(a, places)}</span>
          </span>
          <span className="al-item__time nm-num">
            <time dateTime={a.fired_at}>{whenText(a.fired_at, now)}</time>
            {group.new_count === 0 && <span className="al-ack">{t('Хүлээн авсан')}</span>}
            {a.assignee && <span>{a.assignee.name}</span>}
          </span>
        </button>
      </div>
      {many && (
        <button
          type="button"
          className="al-expand"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
          }}
        >
          {open ? t('Хураах') : t('Бүгдийг харах ({0})', String(group.count))}
        </button>
      )}
      {many && open && (
        // Шинэ нь ирэх, хүлээн авахад дахин ачаална.
        <Members
          key={`${a.id} ${String(group.count)} ${String(group.new_count)}`}
          group={group}
          selected={selected}
          now={now}
          onOpen={onOpen}
          load={loadMembers}
        />
      )}
    </li>
  );
}

function Members({
  group,
  selected,
  now,
  onOpen,
  load,
}: {
  group: AlertGroup;
  selected: string | null;
  now: Date;
  onOpen: (id: string) => void;
  load: (g: AlertGroup) => Promise<Alert[]>;
}) {
  const [list, setList] = useState<Alert[] | 'failed' | null>(null);
  // Бүлэг өөрчлөгдвөл `key`-ээр шинээр үүснэ.
  const [first] = useState(() => ({ group, load }));
  const read = useCallback(() => {
    first.load(first.group).then(setList, () => {
      setList('failed');
    });
  }, [first]);
  useEffect(read, [read]);
  const rows = Array.isArray(list) ? list : [];
  const found = useAddresses(rows.flatMap((x) => (x.location ? [x.location] : [])));
  if (list === null) return <p className="nm-muted al-members__msg">{t('Ачаалж байна…')}</p>;
  if (list === 'failed')
    return (
      <p className="al-members__msg" role="alert">
        {t('Ачаалж чадсангүй')}{' '}
        <button type="button" className="nm-btn nm-btn--ghost nm-btn--sm" onClick={read}>
          {t('Дахин оролдох')}
        </button>
      </p>
    );
  return (
    <ol className="al-members">
      {rows.map((x) => (
        <li key={x.id}>
          <button
            type="button"
            aria-current={x.id === selected ? 'true' : undefined}
            onClick={() => {
              onOpen(x.id);
            }}
          >
            <time className="nm-num" dateTime={x.fired_at}>
              {whenText(x.fired_at, now)}
            </time>
            <span>
              <span>{place(x, found) ?? x.message}</span>
              <span className="nm-muted nm-num">{facts(x)}</span>
            </span>
            {x.acknowledged_at && <span className="al-ack">{t('Хүлээн авсан')}</span>}
          </button>
        </li>
      ))}
    </ol>
  );
}
