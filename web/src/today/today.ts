// «Өнөөдөр»: өөр өөр хуудсанд байгаа асуудлуудаас одоо анхаарах зүйлийг нэг жагсаалт болгоно. Тооцоо энд (React-гүй),
// татах, харуулах нь Today.tsx.
import { t } from '@/i18n/t';
import type { Alert } from '@/alerts/alerts-api';
import type { Driver } from '@/drivers/drivers-api';
import { expiryOf } from '@/drivers/driver-form';
import { type Gap, gapText, isExpected } from '@/network/gaps-api';
import type { Order } from '@/orders/orders-api';
import { isLate } from '@/orders/StatusTag';
import { phoneNumbers } from '@/places/places-api';
import { whenText } from '@/ui/when';
import { documentName, expiryText, type UnitDocument } from '@/units/documents-api';
import { type MaintenancePlan, shortText } from '@/units/maintenance-api';
import { mapLink } from '@/units/map-link';
import type { SilentUnit } from '@/units/silent-api';
import { MOVING_SPEED_KMH, type UnitState } from '@/units/unit-state';
import { formatAge, type UnitRow } from '@/units/units-list';

export const DAY_MS = 86_400_000;
/** Хугацаа нь ойртсон баримт, үнэмлэхийг хэдэн хоногийн өмнөөс харуулах. */
const SOON_DAYS = 14;
/** Нэг төрлийн асуудал жагсаалтыг дүүргэхгүй: үлдсэнийг нэг мөрөөр. */
export const PER_KIND = 3;

const MAX_PAGES = 10;
/** Cursor-оор дуустал (хязгаартай) уншина. */
export async function readAll<T>(
  load: (after: string | null) => Promise<{ data: T[]; next_cursor: string | null }>,
): Promise<T[]> {
  const out: T[] = [];
  let after: string | null = null;
  for (let i = 0; i < MAX_PAGES; i += 1) {
    const page = await load(after);
    out.push(...page.data);
    after = page.next_cursor;
    if (!after) break;
  }
  return out;
}

export const LEVELS = ['high', 'medium', 'low'] as const;
export type Level = (typeof LEVELS)[number];
export const LEVEL_LABEL: Record<Level, string> = {
  high: t('Яаралтай'),
  medium: t('Анхаарах'),
  low: t('Мэдэж байх'),
};

export type Kind =
  'lost' | 'order' | 'alert' | 'licence' | 'maintenance' | 'document' | 'silent' | 'never' | 'action' | 'unassigned' | 'mine';
/** Нэг түвшин доторх дараалал: замд яваа машин, хүлээж буй харилцагч эхэнд. */
const KIND_ORDER: readonly Kind[] = [
  'lost',
  'order',
  'mine',
  'alert',
  'licence',
  'maintenance',
  'document',
  'silent',
  'action',
  'unassigned',
  'never',
];
const MORE: Record<Kind, { text: (n: string) => string; href: string }> = {
  lost: { text: (n) => t('Өөр {0} машин явж байхдаа тасарсан', n), href: '/units?status=offline' },
  order: { text: (n) => t('Өөр {0} захиалга хоцорсон', n), href: '/orders' },
  alert: { text: (n) => t('Өөр {0} төрлийн анхааруулга', n), href: '/alerts' },
  licence: { text: (n) => t('Өөр {0} жолоочийн үнэмлэх', n), href: '/drivers' },
  maintenance: { text: (n) => t('Өөр {0} засвар', n), href: '/units/maintenance' },
  document: { text: (n) => t('Өөр {0} баримт', n), href: '/units/documents' },
  // Доорх төрлүүд нэг мөрөөр нэгтгэгддэг тул илүү гарахгүй.
  silent: { text: (n) => n, href: '/units/silent' },
  never: { text: (n) => n, href: '/units/silent' },
  mine: { text: (n) => n, href: '/alerts?mine=1' },
  action: { text: (n) => n, href: '/orders' },
  unassigned: { text: (n) => n, href: '/routes' },
};

export interface Item {
  key: string;
  level: Level;
  kind: Kind;
  title: string;
  text: string;
  href: string;
  action: string;
  phone?: { label: string; href: string } | undefined;
  /** Ижил төрөл дотор эхэнд гарах нь (бага нь эхэнд). */
  rank: number;
  unitId?: string;
}

/**
 * Явж байхдаа холбоо тасарсан. Зогсоод унтарсан төхөөрөмж хэвийн тул орохгүй; нэг хоногоос удсаныг «мэдээлэл ирээгүй»
 * нэгтгэнэ. Сүлжээ нь ихэвчлэн тасардаг газар бол яаралтай биш (ADR-0051).
 */
export function lostItems(
  rows: readonly UnitRow[],
  states: readonly UnitState[],
  now: number,
  gaps: readonly Gap[] = [],
): Item[] {
  const speed = new Map(states.map((s) => [s.unit_id, s.position?.speed_kmh ?? 0]));
  return rows.flatMap((r): Item[] => {
    const moving = (speed.get(r.rec.id) ?? 0) >= MOVING_SPEED_KMH;
    if (r.status !== 'offline' || !moving || r.lastSeen === null || now - r.lastSeen >= DAY_MS) return [];
    const seen = r.lastSeen;
    // Тайлбар нь яг энэ тасралтынх байх ёстой: хооронд нь холбогдоод дахин тасарсан байж болно.
    const gap = gaps.find((g) => g.unit_id === r.rec.id && Math.abs(Date.parse(g.silent_since) - seen) < 2 * 60_000);
    const why = gap && gapText(gap);
    return [
      {
        key: `lost-${r.rec.id}`,
        level: gap && isExpected(gap) ? 'low' : 'high',
        kind: 'lost',
        title: r.rec.name,
        text: [t('Явж байхдаа холбоо тасарсан, {0} мэдээлэлгүй', formatAge(seen, now)), why].filter(Boolean).join('. '),
        href: mapLink(r.rec.id),
        action: t('Газрын зураг'),
        rank: seen,
        unitId: r.rec.id,
      },
    ];
  });
}

export function silentItems(units: readonly SilentUnit[]): Item[] {
  const never = units.filter((u) => u.never).length;
  const lost = units.length - never;
  const base = { href: '/units/silent', action: t('Харах'), rank: 0 };
  return [
    ...(lost > 0
      ? [
          {
            ...base,
            key: 'silent',
            level: 'medium' as const,
            kind: 'silent' as const,
            title: t('{0} машин', String(lost)),
            text: t('Нэг хоногоос удаан мэдээлэл ирээгүй'),
          },
        ]
      : []),
    ...(never > 0
      ? [
          {
            ...base,
            key: 'never',
            level: 'low' as const,
            kind: 'never' as const,
            title: t('{0} машин', String(never)),
            text: t('Төхөөрөмж нь огт холбогдоогүй'),
          },
        ]
      : []),
  ];
}

const ALERT_LEVEL: Record<Alert['severity'], Level> = { critical: 'high', warning: 'medium', info: 'low' };
/** Нэг машины нэг дүрмийн анхааруулгууд нэг мөр: «Хурд хэтрэлт · 6 удаа · сүүлд 13:40». */
export function alertItems(alerts: readonly Alert[], now: number): Item[] {
  const groups = new Map<string, Alert[]>();
  for (const a of alerts) {
    // Өнгөрсөн хугацааг дахин тооцоход үүссэн нь өнөөдрийн үйл явдал биш.
    if (a.recomputed) continue;
    const key = `${a.unit.id}-${a.rule_id}`;
    const g = groups.get(key);
    if (g) g.push(a);
    else groups.set(key, [a]);
  }
  return [...groups].flatMap(([key, list]): Item[] => {
    const last = list.reduce((x, y) => (Date.parse(y.fired_at) > Date.parse(x.fired_at) ? y : x));
    const at = whenText(last.fired_at, new Date(now));
    return [
      {
        key: `alert-${key}`,
        level: ALERT_LEVEL[last.severity],
        kind: 'alert',
        title: last.unit.name,
        text:
          list.length > 1
            ? t('{0} · {1} удаа · сүүлд {2}', last.rule_name, String(list.length), at)
            : t('{0} · {1}', last.rule_name, at),
        href: `/alerts?id=${last.id}`,
        action: t('Харах'),
        rank: -Date.parse(last.fired_at),
      },
    ];
  });
}

export const assignedItem = (n: number): Item[] =>
  n === 0
    ? []
    : [
        {
          key: 'mine',
          level: 'medium',
          kind: 'mine',
          title: t('Танд оноосон {0} анхааруулга', n >= 100 ? '99+' : String(n)),
          text: t('Хүлээн авах эсвэл тайлбар бичихийг хүлээж байна'),
          href: '/alerts?mine=1',
          action: t('Харах'),
          rank: 0,
        },
      ];

export function orderItems(orders: readonly Order[], now: number): Item[] {
  return orders.flatMap((o): Item[] => {
    if (!isLate(o, now) || o.dropoff.to === null) return [];
    const due = Date.parse(o.dropoff.to);
    const who = o.customer ?? o.dropoff.address;
    const late = t('{0} хоцорсон', formatAge(due, now));
    return [
      {
        key: `order-${o.id}`,
        level: 'high',
        kind: 'order',
        title: t('Захиалга {0}', String(o.number)),
        text: [who, o.route?.unit_name, late].filter(Boolean).join(' · '),
        href: `/orders?order=${o.id}`,
        action: t('Нээх#өнөөдөр'),
        phone: o.phone ? phoneNumbers(o.phone)[0] : undefined,
        rank: due,
      },
    ];
  });
}
export function orderNotes(unassigned: number, actions: number): Item[] {
  return [
    ...(actions > 0
      ? [
          {
            key: 'action',
            level: 'medium' as const,
            kind: 'action' as const,
            title: t('Жолоочийн {0} тэмдэглэл', String(actions)),
            text: t('Захиалгын төлөвтэй зөрсөн, шийдвэр хүлээж байна'),
            href: '/orders',
            action: t('Шийдэх'),
            rank: 0,
          },
        ]
      : []),
    ...(unassigned > 0
      ? [
          {
            key: 'unassigned',
            level: 'low' as const,
            kind: 'unassigned' as const,
            title: t('{0} захиалга', String(unassigned)),
            text: t('Машинд оноогоогүй байна'),
            href: '/routes',
            action: t('Оноох'),
            rank: 0,
          },
        ]
      : []),
  ];
}

/** Хугацаа дууссан үнэмлэхтэй хүн машинтай байвал яаралтай; машингүй бол яарах зүйлгүй тул орохгүй. */
export function licenceItems(drivers: readonly Driver[], now: number): Item[] {
  return drivers.flatMap((d): Item[] => {
    const e = expiryOf(d.licence_expires_on, new Date(now));
    if (!e || e.level === 'ok' || !d.assignment || !d.licence_expires_on) return [];
    const at = Date.parse(d.licence_expires_on);
    if (e.level === 'soon' && at - now > SOON_DAYS * DAY_MS) return [];
    return [
      {
        key: `licence-${d.id}`,
        level: e.level === 'expired' ? 'high' : 'low',
        kind: 'licence',
        title: d.name,
        text:
          e.level === 'expired'
            ? t('Үнэмлэхийн хугацаа дууссан ч {0} машинтай байна', d.assignment.unit?.name ?? t('өөр бүлгийн'))
            : t('Үнэмлэх: {0}', e.text),
        href: `/drivers?driver=${d.id}`,
        action: t('Харах'),
        phone: d.phone ? phoneNumbers(d.phone)[0] : undefined,
        rank: at,
      },
    ];
  });
}

export function documentItems(docs: readonly UnitDocument[]): Item[] {
  return docs.flatMap((d): Item[] => {
    if (d.days_left === null || d.days_left > SOON_DAYS || d.state === 'replaced') return [];
    return [
      {
        key: `document-${d.id}`,
        level: d.days_left <= 0 ? 'medium' : 'low',
        kind: 'document',
        title: d.unit.name,
        text: t('{0} · {1}', documentName(d), expiryText(d)),
        href: '/units/documents',
        action: t('Сунгах'),
        rank: d.days_left,
      },
    ];
  });
}

export function maintenanceItems(plans: readonly MaintenancePlan[]): Item[] {
  return plans.flatMap((p, i): Item[] =>
    p.state === 'ok'
      ? []
      : [
          {
            key: `maintenance-${p.id}`,
            level: p.state === 'overdue' ? 'medium' : 'low',
            kind: 'maintenance',
            title: p.unit.name,
            text: t('{0} · {1}', p.name, shortText(p)),
            href: `/units/maintenance?unit=${p.unit.id}`,
            action: t('Харах'),
            // Сервер хамгийн их хэтэрснээс нь эрэмбэлсэн.
            rank: i,
          },
        ],
  );
}

export interface Section {
  level: Level;
  items: Item[];
  /** Нуусан мөрүүд: төрөл бүрт нэг. */
  more: { kind: Kind; text: string; href: string }[];
}
export function sections(items: readonly Item[]): Section[] {
  return LEVELS.flatMap((level): Section[] => {
    const out: Section = { level, items: [], more: [] };
    for (const kind of KIND_ORDER) {
      const same = items.filter((i) => i.level === level && i.kind === kind).sort((a, b) => a.rank - b.rank);
      out.items.push(...same.slice(0, PER_KIND));
      const rest = same.length - PER_KIND;
      if (rest > 0) out.more.push({ kind, text: MORE[kind].text(String(rest)), href: MORE[kind].href });
    }
    return out.items.length > 0 ? [out] : [];
  });
}
