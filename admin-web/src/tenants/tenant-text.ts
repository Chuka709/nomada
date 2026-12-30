// Харилцагчийн төлөв, лимит, түүхийн бичвэр (UI-гүй, тестлэгдэнэ).
import { type Item, ITEM_LABEL, money, monthName, priceText } from '@/billing/module-text';
import { dateTime, userZone } from '@/ui/zone';
import type { Closing, DataExport, HistoryItem, Status, Tenant } from './tenants-api';

export const STATUS_LABEL: Record<Status, string> = {
  active: 'Идэвхтэй',
  soft_blocked: 'Төлбөрийн хаалт',
  suspended: 'Гэрээ зогссон',
};
/** Төлөв солиход харилцагчид юу болох (ADR-0024 §5). */
export const STATUS_EFFECT: Record<Status, string> = {
  active: 'Вэб, апп, API хэвийн ажиллана.',
  soft_blocked:
    'Вэб, апп, API хаагдаж, төлбөрийн мэдэгдэл гарна. Төхөөрөмжийн өгөгдөл хүлээн авсаар, сарын төлбөр үргэлжилнэ.',
  suspended:
    'Вэб, апп, API хаагдаж, төхөөрөмжийн өгөгдөл хүлээн авахгүй. Эзэн зөвхөн өгөгдлөө татна. 30 хоногийн дараа өгөгдлийг бүрмөсөн устгаж болно. Энэ сарын төлбөр хэвээр, дараа сараас тооцохгүй.',
};
export const TIMEZONES = [
  { id: 'Asia/Ulaanbaatar', label: 'Улаанбаатар (UTC+8)' },
  { id: 'Asia/Hovd', label: 'Ховд (UTC+7)' },
] as const;
export const timezoneLabel = (id: string): string => TIMEZONES.find((t) => t.id === id)?.label ?? id;

/** Лимитийн 90%-д хүрсэн бол шинэ машин нэмэхээс өмнө нэмэгдүүлэх хэрэгтэй. */
export const nearLimit = (t: Pick<Tenant, 'units' | 'unit_limit'>): boolean => t.units >= t.unit_limit * 0.9;

const fold = (s: string): string => s.toLocaleLowerCase('mn').trim();
export const filterTenants = (all: readonly Tenant[], q: string, status: Status | ''): Tenant[] =>
  all.filter((t) => (status === '' || t.status === status) && fold(t.name).includes(fold(q)));

export const monthText = monthName;

const str = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '—');
const statusText = (v: unknown): string =>
  typeof v === 'string' && v in STATUS_LABEL ? STATUS_LABEL[v as Status] : str(v);

const itemText = (v: string | null): string => (v !== null && v in ITEM_LABEL ? ITEM_LABEL[v as Item] : str(v));
const priceOf = (x: Record<string, unknown> | null): string => {
  const basis = x?.['basis'];
  return (basis === 'unit' || basis === 'tenant') && x
    ? priceText({ basis, amount: Number(x['amount']) })
    : 'жагсаалтын үнэ';
};

const LINK_STATE: Record<DataExport['links'][number]['state'], string> = {
  pending: 'илгээж байна',
  sent: 'илгээсэн',
  failed: 'и-мэйл хүрсэнгүй',
  skipped: 'илгээгээгүй',
};
export function exportText(e: DataExport): { status: string; links: string } {
  const size =
    e.bytes === null
      ? ''
      : e.bytes < 1024 ** 3
        ? `${String(Math.ceil(e.bytes / 1024 ** 2))} МБ`
        : `${(e.bytes / 1024 ** 3).toFixed(1)} ГБ`;
  const status = {
    queued: 'Дараалалд',
    running: `Бэлдэж байна: ${String(e.units_done)} / ${String(e.units_total)} машин`,
    ready: `Бэлэн, ${size}`,
    failed: 'Бэлдэж чадсангүй',
    expired: 'Хугацаа дууссан',
  }[e.status];
  return { status, links: e.links.map((l) => `${l.email}: ${LINK_STATE[l.state]}`).join(', ') };
}

export const dayText = (iso: string, tz = userZone()): string => dateTime(Date.parse(iso), tz).slice(0, 10);
const STEP: Record<string, string> = {
  accounts: 'нэвтрэх бүртгэл (Keycloak)',
  rows: 'сангийн мөр',
  files: 'зураг, файл',
  clickhouse: 'байршлын түүх (ClickHouse)',
  valkey: 'сүүлийн төлөв (Valkey)',
  outbox: 'Kafka-д мэдэгдэх (relay)',
  finish: 'төгсгөлийн шалгалт',
};
export const stepText = (step: string): string => STEP[step] ?? step;
const mailText = (m: Closing['mails']['closed']): string =>
  !m || m.sent + m.failed + m.pending === 0
    ? 'идэвхтэй эзэнгүй тул илгээгээгүй'
    : m.failed > 0
      ? 'хүрсэнгүй, утсаар холбогдоно уу'
      : m.pending > 0
        ? 'илгээж байна'
        : 'илгээсэн';
export const mailLines = (c: Pick<Closing, 'mails' | 'state'>): [string, string][] =>
  c.state === 'done'
    ? [['Баталгааны и-мэйл', mailText(c.mails.deleted)]]
    : [
        ['Мэдэгдэл', mailText(c.mails.closed)],
        ...(c.mails.reminder ? [['Сануулга', mailText(c.mails.reminder)] as [string, string]] : []),
      ];

const ROWS: [string, string][] = [
  ['units', 'Машин'],
  ['devices', 'Төхөөрөмж'],
  ['drivers', 'Жолооч'],
  ['users', 'Хэрэглэгч'],
  ['orders', 'Захиалга'],
  ['routes', 'Маршрут'],
  ['geofences', 'Геозон'],
  ['alerts', 'Анхааруулга'],
];
/** Устгасны акт: тэг мөрийг орхино, үлдсэн хүснэгтүүд «Бусад бичлэг»-д нийлнэ. */
export function purgedLines(c: Closing['counts']): [string, number][] {
  const named = new Set(ROWS.map(([t]) => t));
  const other = Object.entries(c.rows).reduce((n, [t, x]) => (named.has(t) ? n : n + x), 0);
  const all: [string, number][] = [
    ...ROWS.map(([t, label]): [string, number] => [label, c.rows[t] ?? 0]),
    ['Байршлын бичлэг', c.positions],
    ['Төхөөрөмжийн түүхий өгөгдөл', c.raw_packets],
    ['Холболтын түүх', c.device_connections],
    ['Зураг, файл', c.files],
    ['Нэвтрэх бүртгэл', c.accounts],
    ['Бусад бичлэг', other],
  ];
  return all.filter(([, n]) => n > 0);
}

const moneyOf = (v: unknown): string => money(Number(v ?? 0));

/** Түүхийн нэг мөр: юу хийсэн, юунаас юу болсон. */
export function historyText(h: Pick<HistoryItem, 'action' | 'object_id' | 'before' | 'after'>): {
  title: string;
  lines: string[];
} {
  const a = h.after ?? {};
  const b = h.before ?? {};
  switch (h.action) {
    case 'tenant.create':
      return {
        title: 'Харилцагч үүсгэсэн',
        lines: [
          `Машины лимит ${str(a['unit_limit'])}`,
          ...(Array.isArray(a['modules'])
            ? [`Модуль: ${a['modules'].map((m) => itemText(String(m))).join(', ') || 'үгүй'}`]
            : []),
        ],
      };
    case 'tenant.update': {
      const lines: string[] = [];
      if (a['name'] !== b['name']) lines.push(`Нэр: ${str(b['name'])} → ${str(a['name'])}`);
      if (a['unit_limit'] !== b['unit_limit'])
        lines.push(`Машины лимит: ${str(b['unit_limit'])} → ${str(a['unit_limit'])}`);
      if (a['status'] !== b['status']) lines.push(`Төлөв: ${statusText(b['status'])} → ${statusText(a['status'])}`);
      return { title: 'Мэдээлэл өөрчилсөн', lines };
    }
    case 'tenant.rule_limit': {
      const text = (v: unknown): string => (v === null || v === undefined ? 'машины тооноос' : str(v));
      return {
        title: 'Дүрмийн ачааллын хязгаар өөрчилсөн',
        lines: [`${text(b['rule_cost_limit'])} → ${text(a['rule_cost_limit'])}`],
      };
    }
    case 'tenant.invite_owner':
      return { title: 'Эзнийг урьсан', lines: [`${str(a['name'])}, ${str(a['email'])}`] };
    case 'tenant.reset_owner_mfa':
      return { title: 'Эзний хоёр шатлалтыг сэргээсэн', lines: [str(a['email'])] };
    case 'support_view.create':
      return { title: 'Хэрэглэгчээр харах холбоос үүсгэсэн', lines: [str(a['name'])] };
    case 'data_export.send':
      return { title: 'Өгөгдөл татах холбоос илгээсэн', lines: [] };
    case 'tenant.purge':
      return { title: 'Бүх өгөгдлийг устгахыг баталсан', lines: [] };
    case 'tenant.purged':
      return { title: 'Бүх өгөгдлийг устгаж дууссан', lines: [] };
    case 'unknown_device.assign':
      return { title: 'Төхөөрөмж оноосон', lines: [str(h.object_id)] };
    case 'installer.logins':
      return { title: 'Суурилуулагчийн нэвтрэлтийн түүхийг үзсэн', lines: [] };
    case 'installation_job.create':
      return { title: 'Суурилуулалтын ажил үүсгэсэн', lines: [] };
    case 'installation_job.extend':
      return { title: 'Суурилуулалтын хугацаа өөрчилсөн', lines: [] };
    case 'installation_job.invite':
      return { title: 'Суурилуулагчид шинэ холбоос гаргасан', lines: [] };
    case 'installation_job.cancel':
      return { title: 'Суурилуулалтын ажил цуцалсан', lines: [] };
    case 'module.enable':
      return { title: `Модуль асаасан: ${itemText(h.object_id)}`, lines: [] };
    case 'module.cancel':
      return { title: `Модуль цуцалсан: ${itemText(h.object_id)}`, lines: [] };
    case 'flag.enable':
    case 'flag.disable':
      return {
        title: `Туршилтын функц ${h.action === 'flag.enable' ? 'асаасан' : 'унтраасан'}: ${str(a['title'])}`,
        lines: [],
      };
    case 'module_request.approve':
    case 'module_request.reject':
      return {
        title: `Модулийн хүсэлт ${h.action === 'module_request.approve' ? 'баталсан' : 'татгалзсан'}: ${itemText(h.object_id)}`,
        lines: [a['action'] === 'enable' ? `Асаах, ${priceOf(a)}` : 'Цуцлах'],
      };
    case 'tenant_price.set':
      return {
        title: `Гэрээний үнэ: ${itemText(h.object_id)}`,
        lines: [`${priceOf(h.before)} → ${priceOf(h.after)}, ${monthName(str(a['from']))}аас`],
      };
    case 'billing_details.update':
      return { title: 'Төлөгчийн мэдээлэл өөрчилсөн', lines: [`${str(a['legal_name'])}, ${str(a['register_no'])}`] };
    case 'invoice.create':
      return a['kind'] === 'correction'
        ? { title: `Залруулгын ноорог үүсгэсэн: ${str(a['corrects'])}`, lines: [] }
        : { title: 'Гар нэхэмжлэлийн ноорог үүсгэсэн', lines: [] };
    case 'invoice.lines':
      return { title: 'Нэхэмжлэлийн гар мөр өөрчилсөн', lines: [] };
    case 'invoice.issue':
      return { title: `Нэхэмжлэл гаргасан: ${str(a['number'])}`, lines: [moneyOf(a['total'])] };
    case 'invoice.skip':
      return { title: 'Нэхэмжлэл алгассан', lines: [moneyOf(a['total'])] };
    case 'invoice.reopen':
      return { title: 'Алгассан нэхэмжлэлийг ноорог болгосон', lines: [moneyOf(a['total'])] };
    case 'invoice.ebarimt':
      return { title: 'И-баримт тэмдэглэсэн', lines: [str(a['ebarimt_id'])] };
    case 'invoice.resend':
      return { title: 'Нэхэмжлэлийг дахин илгээсэн', lines: [] };
    case 'payment.add':
      return {
        title: `Төлбөр бүртгэсэн: ${str(a['number'])}`,
        lines: [`${moneyOf(a['amount'])}, ${str(a['paid_on'])}`],
      };
    case 'payment.void':
      return { title: 'Төлбөрийг хүчингүй болгосон', lines: [`${moneyOf(b['amount'])}, ${str(b['paid_on'])}`] };
    default:
      return { title: h.action, lines: [] };
  }
}
