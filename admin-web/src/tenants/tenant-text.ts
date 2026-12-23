// Харилцагчийн төлөв, лимит, түүхийн бичвэр (UI-гүй, тестлэгдэнэ).
import { type Item, ITEM_LABEL, monthName, priceText } from '@/billing/module-text';
import type { HistoryItem, Status, Tenant } from './tenants-api';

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
  suspended: 'Вэб, апп, API хаагдана. Энэ сарын төлбөр хэвээр, дараа сараас тооцохгүй.',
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
    case 'tenant.invite_owner':
      return { title: 'Эзнийг урьсан', lines: [`${str(a['name'])}, ${str(a['email'])}`] };
    case 'unknown_device.assign':
      return { title: 'Төхөөрөмж оноосон', lines: [str(h.object_id)] };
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
    default:
      return { title: h.action, lines: [] };
  }
}
