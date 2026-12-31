import { amount } from '../billing/invoice-files';
import { localUnit, type Measures, speedText } from '../common/measures';
import { type Language, type T, translator } from '../i18n/t';
import type { AlertSensor, ClosingMail, DataExportMail, DocumentMail, InvoiceMail, Item, LoginMail, MaintenanceMail, Machines, Message, MorningBrief, ReportMail, SupportMail } from './types';

// Мэдэгдлийн агуулга, хүлээн авагчийн хэлээр (ADR-0032). Гадаад сувагт жолоочийн нэр, яг координат орохгүй — холбоосоор нэвтэрч үзнэ (ADR-0019 §7).

const SEVERITY = { info: 'Мэдээлэл', warning: 'Анхааруулга', critical: 'Ноцтой' } as const;
const label = (i: Item, t: T): string => t(SEVERITY[i.severity ?? 'info']);
const unit = (i: Item): string =>
  i.plate_number && i.plate_number !== i.unit_name ? `${i.unit_name ?? ''} (${i.plate_number})` : (i.unit_name ?? '');

const measure = (v: number, unit: string): string => `${String(v).replace('-', '−')}${unit ? ` ${unit}` : ''}`;
/** «Тэжээл: 21.4 В». Хязгаартайгаа ижил болтол тоймлохгүй: «21.996 В (хязгаар 22 В)». */
const local = (s: AlertSensor, m: Measures, t: T): AlertSensor => {
  const { unit, factor } = localUnit(s.unit, m, t);
  return factor === 1 ? s : { ...s, unit, value: s.value * factor, limit: Number((s.limit * factor).toFixed(2)) };
};
function reading(s: AlertSensor, t: T): string {
  if (s.kind === 'digital') return `${s.name}: ${t(s.value === 0 ? 'үгүй' : 'тийм')}`;
  const round = (v: number, digits: number): number => Number(v.toFixed(digits));
  let digits = 2;
  while (digits < 6 && round(s.value, digits) === round(s.limit, digits)) digits += 1;
  return `${s.name}: ${measure(round(s.value, digits), s.unit)}`;
}

function when(at: Date | null, timeZone: string): string {
  if (!at) return '';
  // sv-SE: 2026-12-22 14:05
  return new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'short', timeZone }).format(at);
}
const escape = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => `&#${String(c.charCodeAt(0))};`);

const MAX_SUBJECT = 150;
/** Нэгтгэсэн 10 мөр Telegram-ын 4096 тэмдэгтэд багтана. */
const MAX_LINE = 350;
const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

export interface Text {
  subject: string;
  title: string;
  lines: string[];
  link: { label: string; url: string };
}

export function compose(m: Message, webUrl: string): Text {
  const t = translator(m.language);
  const zone = m.target.timezone;
  const [first] = m.items;
  const sensors = (i: Item): AlertSensor[] => (i.sensors ?? []).map((s) => local(s, m.measures, t));
  if (m.event === 'test' || !first) {
    return {
      subject: t('Туршилтын мэдэгдэл'),
      title: t('Туршилтын мэдэгдэл'),
      lines: [t('Энэ суваг зөв тохируулагдсан байна. Анхааруулга ийм хэлбэрээр ирнэ.')],
      link: { label: t('Мэдэгдлийн тохиргоо'), url: `${webUrl}/settings/notifications` },
    };
  }
  if (m.event === 'webhook_disabled') {
    const title = t('«{0}» webhook зогслоо', m.target.webhook_name ?? '');
    return {
      subject: title,
      title,
      lines: [
        t('Хүлээн авагч 3 хоног дараалан хариу өгөөгүй тул илгээхээ зогсоолоо.'),
        t('Хүлээн авагчаа шалгаад тохиргооноос дахин асаана уу. Энэ хооронд гарсан анхааруулга анхааруулгын төвд байгаа.'),
      ],
      link: { label: t('Webhook-ийн тохиргоо'), url: `${webUrl}/settings/webhooks` },
    };
  }
  if (m.total > 1) {
    const rest = m.total - m.items.length;
    const what = (i: Item): string =>
      i.message ? `${i.message} (${label(i, t)})` : [`${i.rule_name ?? ''} (${label(i, t)})`, ...sensors(i).map((s) => reading(s, t))].join(' · ');
    return {
      subject: t('{0} шинэ анхааруулга', m.total),
      title: t('{0} шинэ анхааруулга', m.total),
      lines: [
        ...m.items.map((i) => clip(`${when(i.fired_at, zone)} · ${unit(i)} · ${what(i)}`, MAX_LINE)),
        ...(rest > 0 ? [t('ба өөр {0}', rest)] : []),
      ],
      link: { label: t('Анхааруулгын төв'), url: `${webUrl}/alerts` },
    };
  }
  return {
    subject: `${label(first, t)}: ${first.message ? clip(first.message, MAX_SUBJECT) : `${first.rule_name ?? ''} — ${first.unit_name ?? ''}`}`,
    title: first.message ?? first.rule_name ?? '',
    lines: [
      ...(first.message ? [t('Дүрэм: {0}', first.rule_name ?? '')] : []),
      t('Машин: {0}', unit(first)),
      t('Түвшин: {0}', label(first, t)),
      t('Цаг: {0}', when(first.fired_at, zone)),
      ...sensors(first).map((s) => (s.kind === 'digital' ? reading(s, t) : t('{0} (хязгаар {1})', reading(s, t), measure(s.limit, s.unit)))),
      ...(first.max_speed_kmh !== null && first.max_speed_kmh >= 1 ? [t('Дээд хурд: {0}', speedText(Math.round(first.max_speed_kmh), m.measures, t))] : []),
    ],
    link: { label: t('Дэлгэрэнгүй'), url: `${webUrl}/alerts?id=${first.alert_id ?? ''}` },
  };
}

/** Хөтчийн мэдэгдэл (web/public/alert-sw.js уншина). Push үйлчилгээ 4096 байтаас ихийг авахгүй; кирилл үсэг 2 байт. */
export interface PushNote {
  title: string;
  body: string;
  /** Ижил tag-тай нь давхардахгүй. */
  tag: string;
  path: string;
  severity: 'info' | 'warning' | 'critical';
  test: boolean;
  /** `title`, `body`-гийн хэл: дэлгэц уншигчид. */
  lang: Language;
}
const MAX_PUSH_TITLE = 120;
const MAX_PUSH_BODY = 600;
export function composePush(m: Message): PushNote {
  const lang = m.language;
  const t = translator(lang);
  const [first] = m.items;
  if (m.event === 'test' || !first) {
    return {
      title: t('Туршилтын мэдэгдэл'),
      body: t('Nomada хаалттай байхад анхааруулга ингэж ирнэ'),
      tag: 'test',
      path: '/settings/notifications',
      severity: 'info',
      test: true,
      lang,
    };
  }
  const time = (i: Item): string => when(i.fired_at, m.target.timezone).slice(-5);
  const severity: PushNote['severity'] = (['critical', 'warning'] as const).find((s) => m.items.some((i) => i.severity === s)) ?? 'info';
  const base = { tag: first.alert_id ?? m.message_id, severity, test: false, lang };
  if (m.total > 1) {
    const shown = m.items.slice(0, 3).map((i) => clip(`${time(i)} · ${unit(i)} · ${i.rule_name ?? ''}`, 150));
    const rest = m.total - shown.length;
    return {
      ...base,
      title: t('{0} шинэ анхааруулга', m.total),
      body: [...shown, ...(rest > 0 ? [t('ба өөр {0}', rest)] : [])].join('\n'),
      path: '/alerts',
    };
  }
  const tail = `${label(first, t)} · ${time(first)}`;
  const detail = first.message ?? (first.sensors ?? []).map((s) => reading(local(s, m.measures, t), t)).join(' · ');
  return {
    ...base,
    title: clip(first.message ? (first.rule_name ?? '') : `${first.rule_name ?? ''} — ${unit(first)}`, MAX_PUSH_TITLE),
    body: [...(detail ? [clip(detail, MAX_PUSH_BODY)] : []), first.message ? clip(`${unit(first)} · ${tail}`, 200) : tail].join('\n'),
    path: `/alerts?id=${first.alert_id ?? ''}`,
  };
}

export function composeReport(r: ReportMail, webUrl: string): Text {
  const t = translator(r.language);
  const days = r.from_date === r.to_date ? r.from_date : `${r.from_date} – ${r.to_date}`;
  const all = r.scope_label === 'Бүх машин';
  const scope = all ? t('Бүх машин') : r.scope_label;
  const lines = [t('Хугацаа: {0}', days), t('Машин: {0}', all || r.units > 1 ? t('{0} (нийт {1})', scope, r.units) : scope)];
  return r.done
    ? {
        subject: t('Тайлан: {0}, {1}', r.schedule_name, days),
        title: r.schedule_name,
        lines: [...lines, t('Нэвтэрч үзнэ. Excel, PDF, CSV файлаар татаж болно. 30 хоног хадгалагдана.')],
        link: { label: t('Тайланг нээх'), url: `${webUrl}/reports?id=${r.id}` },
      }
    : {
        subject: t('Тайлан гарсангүй: {0}, {1}', r.schedule_name, days),
        title: t('«{0}» тайлан гарсангүй', r.schedule_name),
        lines: [...lines, t('Шалтгааныг тайлангийн хуудаснаас харж, дахин захиална уу. Дараагийн тайлан хуваарийн дагуу гарна.')],
        link: { label: t('Дэлгэрэнгүй'), url: `${webUrl}/reports?id=${r.id}` },
      };
}

/** Захидал хүлээн авагчийн хэлээр, хавсаргасан нэхэмжлэл өөрөө монгол (ADR-0031). */
export function composeInvoice(m: InvoiceMail, webUrl: string): Text {
  const t = translator(m.language);
  const d = m.doc;
  const number = d.number ?? '';
  const link = { label: t('Нэхэмжлэлийг нээх'), url: `${webUrl}/settings/invoices?id=${m.invoice_id}` };
  if (d.kind === 'correction') {
    const title = t('Залруулгын нэхэмжлэл {0}', number);
    return {
      subject: title,
      title,
      lines: [t('{0} нэхэмжлэлийг залруулсан дүн: {1} ₮', d.corrects?.number ?? '', amount(d.total)), t('Төлөх үлдэгдэл үүгээр өөрчлөгдсөн. PDF хавсаргав.')],
      link,
    };
  }
  const pay = d.seller
    ? [t('Данс: {0}', `${d.seller.bank_name}, ${d.seller.bank_account}, ${d.seller.name}`), t('Гүйлгээний утга: {0}', number)]
    : [];
  const due = t('Төлөх хугацаа: {0}', d.due_on ?? '');
  if (m.kind === 'issued') {
    const zero = m.outstanding <= 0;
    const title = d.month ? t('Нэхэмжлэл, {0} оны {1}-р сар', d.month.slice(0, 4), Number(d.month.slice(5, 7))) : t('Нэхэмжлэл');
    return {
      subject: `${title}: ${amount(d.total)} ₮`,
      title,
      lines: [t('Дугаар: {0}', number), t('Нийт дүн: {0} ₮', amount(d.total)), ...(zero ? [t('Төлөх дүнгүй.')] : [due, ...pay]), t('Нэхэмжлэлийг хавсаргав.')],
      link,
    };
  }
  const late = m.kind === 'overdue';
  return {
    subject: late ? t('Төлбөрийн хугацаа хэтэрсэн: {0}', number) : t('Төлбөрийн сануулга: {0}, {1}', number, d.due_on ?? ''),
    title: late ? t('Төлбөрийн хугацаа хэтэрсэн') : t('Төлөх хугацаа дөхөж байна'),
    lines: [
      t('Нэхэмжлэл: {0}', number),
      t('Төлөх үлдэгдэл: {0} ₮', amount(m.outstanding)),
      due,
      ...pay,
      late
        ? t('Төлөөгүй хэвээр бол вэб, аппын эрх хязгаарлагдаж болно. Саяхан төлсөн бол энэ захидлыг үл тооно уу.')
        : t('Төлсөн бол энэ захидлыг үл тооно уу.'),
    ],
    link,
  };
}

const DOCUMENT = { insurance: 'Даатгал', inspection: 'Техникийн үзлэг', permit: 'Зөвшөөрөл', registration: 'Гэрчилгээ', other: 'Бусад#баримт' } as const;
const DAY_MS = 86_400_000;

/** Дугаар, олгосон байгууллагыг бичихгүй: и-мэйлд зөвхөн аль машины юу, хэзээ дуусахыг. */
export function composeDocuments(m: DocumentMail, webUrl: string): Text {
  const t = translator(m.language);
  const left = (d: string): number => Math.round((Date.parse(d) - Date.parse(m.today)) / DAY_MS);
  const what = (i: DocumentMail['items'][number]): string =>
    i.kind === 'other' ? (i.title ?? t(DOCUMENT.other)) : t(DOCUMENT[i.kind]) + (i.title ? ` (${i.title})` : '');
  const machine = (i: DocumentMail['items'][number]): string =>
    i.plate_number && i.plate_number !== i.unit_name ? `${i.unit_name} (${i.plate_number})` : i.unit_name;
  const state = (n: number): string => (n < 0 ? t('{0} хоногийн өмнө дууссан', -n) : n === 0 ? t('өнөөдөр дуусна') : t('{0} хоног үлдсэн', n));
  const rest = m.total - m.items.length;
  const [one] = m.items;
  const title =
    m.total === 1 && one ? `${machine(one)}: ${what(one)} ${state(left(one.expires_on))}` : t('{0} баримтын хугацааг шалгана уу', m.total);
  return {
    subject: title,
    title,
    lines: [
      ...m.items.map((i) => `${machine(i)} · ${what(i)} · ${i.expires_on}, ${state(left(i.expires_on))}`),
      ...(rest > 0 ? [t('ба өөр {0}', rest)] : []),
      t('Сунгасан бол шинэ баримтыг нэмнэ үү: хуучных нь сануулга зогсоно.'),
    ],
    link: { label: t('Баримтуудыг нээх'), url: `${webUrl}/units/documents` },
  };
}

/** Гүйлтийн тоог бичихгүй: илгээх хооронд хуучирна, нарийн нь хуудсанд. */
export function composeMaintenance(m: MaintenanceMail, webUrl: string): Text {
  const t = translator(m.language);
  const line = (i: MaintenanceMail['items'][number]): string => {
    const machine = i.plate_number && i.plate_number !== i.unit_name ? `${i.unit_name} (${i.plate_number})` : i.unit_name;
    return `${machine} · ${i.name} · ${i.state === 'overdue' ? t('хийх хугацаа өнгөрсөн') : t('хийх хугацаа дөхсөн')}`;
  };
  const rest = m.total - m.items.length;
  const [one] = m.items;
  const title = m.total === 1 && one ? line(one) : t('{0} засвар үйлчилгээг төлөвлөнө үү', m.total);
  return {
    subject: title,
    title,
    lines: [
      ...m.items.map((i) => line(i) + (i.due_on ? ` · ${i.due_on}` : '')),
      ...(rest > 0 ? [t('ба өөр {0}', rest)] : []),
      t('Хийсэн бол хуудсанд тэмдэглэнэ үү: дараагийн тооцоо шинээр эхэлнэ.'),
    ],
    link: { label: t('Засвар үйлчилгээг нээх'), url: `${webUrl}/units/maintenance` },
  };
}

const MAX_OWNERS = 2;
/** Өглөөний товч мэдээ (ADR-0050): зургаа хүртэл мөр, жолоочийн нэргүй. */
export function composeBrief(m: MorningBrief, webUrl: string): Text {
  const t = translator(m.language);
  const { alerts, orders, silent, licences, documents, maintenance } = m.content;
  const line = (what: string, x: Machines): string => {
    if (x.units.length === 0) return what;
    const rest = x.machines - x.units.length;
    return clip(`${what}. ${t('Машинууд: {0}', x.units.join(', '))}${rest > 0 ? ` ${t('ба өөр {0}', rest)}` : ''}`, MAX_LINE);
  };
  const lines: string[] = [];
  if (alerts) {
    const others = alerts.owners.slice(MAX_OWNERS).reduce((n, o) => n + o.n, 0);
    const who = [
      ...alerts.owners.slice(0, MAX_OWNERS).map((o) => `${clip(o.name, 60)} ${String(o.n)}`),
      ...(others > 0 ? [t('бусад {0}', others)] : []),
      ...(alerts.unassigned > 0 ? [t('хариуцагчгүй {0}', alerts.unassigned)] : []),
    ];
    const what = t('Анхааруулга: {0} шийдээгүй', alerts.total) + (alerts.critical > 0 ? `, ${t('ноцтой {0}', alerts.critical)}` : '');
    lines.push(`${what}. ${alerts.owners.length === 0 ? t('Хариуцагч томилоогүй') : t('Хариуцагч: {0}', who.join(', '))}`);
  }
  if (orders) lines.push(line(t('Захиалга: {0} хоцорсон', orders.total), orders));
  if (silent) {
    lines.push('unknown' in silent ? t('Машинууд холбоотой эсэхийг шалгаж чадсангүй') : line(t('Нэг хоног мэдээлэл ирээгүй: {0} машин', silent.total), silent));
  }
  if (licences) lines.push(line(t('Жолоочийн үнэмлэх: {0} хугацаа дууссан', licences.total), licences));
  if (documents) lines.push(line(t('Машины баримт: {0} хугацаа дууссан', documents.total), documents));
  if (maintenance) lines.push(line(t('Засвар үйлчилгээ: {0} хугацаа өнгөрсөн', maintenance.total), maintenance));
  // Шалгаж чадаагүй нь анхаарах зүйл биш.
  const found = lines.length - (silent && 'unknown' in silent ? 1 : 0);
  const title = found > 0 ? t('Өглөөний мэдээ: анхаарах {0} зүйл', found) : t('Өглөөний мэдээ: машинуудыг шалгаж чадсангүй');
  return {
    subject: title,
    title,
    lines: [...lines, t('Энэ мэдээг байгууллагын админ танд асаасан. Хэрэггүй бол админаараа цуцлуулна уу.')],
    link: { label: t('Өнөөдрийн ажлыг нээх'), url: `${webUrl}/today` },
  };
}

/** IP бичихгүй: хуудсанд нь байгаа. */
export function composeLogin(m: LoginMail, webUrl: string): Text {
  const t = translator(m.language);
  const device = [m.browser, m.os].filter(Boolean).join(', ') || t('Танигдаагүй хөтөч');
  return {
    subject: t('Шинэ төхөөрөмжөөс нэвтэрлээ: {0}', device),
    title: t('Таны бүртгэлээр шинэ төхөөрөмжөөс нэвтэрлээ'),
    lines: [
      t('Төхөөрөмж: {0}', device),
      t('Цаг: {0}', `${when(m.signed_in_at, m.timezone)} (${m.timezone})`),
      t('Та өөрөө нэвтэрсэн бол юу ч хийх шаардлагагүй.'),
      t('Та биш бол тэр төхөөрөмжийг гаргаад, нууц үгээ солино уу.'),
    ],
    link: { label: t('Нэвтэрсэн төхөөрөмжөө шалгах'), url: `${webUrl}/settings/sessions` },
  };
}

const fileSize = (n: number, t: T): string =>
  n < 1024 * 1024 ? t('1 МБ-аас бага') : n < 1024 ** 3 ? t('{0} МБ', Math.round(n / 1024 ** 2)) : t('{0} ГБ', (n / 1024 ** 3).toFixed(1));
/** Token нь `#`-ийн ард: серверийн лог, Referer-т үлдэхгүй. */
export function composeDataExport(m: DataExportMail, token: string, webUrl: string): Text {
  const t = translator(m.language);
  return {
    subject: t('{0}: өгөгдлөө татах холбоос', m.organization),
    title: t('{0}-ийн өгөгдөл бэлэн боллоо', m.organization),
    lines: [
      t('Хэмжээ: {0}', fileSize(m.bytes, t)),
      t('Холбоос хүчинтэй: {0} хүртэл', when(m.expires_at, m.timezone)),
      t('Машин, жолооч, захиалга, байршлын түүх зэрэг байгууллагын бүх өгөгдөл багтсан. Холбоосыг бусдад бүү дамжуулаарай: нууц үггүй нээгдэнэ.'),
    ],
    link: { label: t('Өгөгдлөө татах'), url: `${webUrl}/export#${token}` },
  };
}

/** Дэмжлэгийн хүсэлт: мессежийн агуулга орохгүй, холбоосоор нэвтэрч уншина. `inbox` (манай ажилтанд) үргэлж монгол. */
export function composeSupport(m: SupportMail, base: string): Text {
  const t = translator(m.kind === 'reply' ? m.language : 'mn');
  const about = `№${String(m.number)} «${m.subject}»`;
  if (m.kind === 'reply') {
    return {
      subject: t('Таны хүсэлтэд хариу ирлээ: №{0}', m.number),
      title: t('Nomada-гийн дэмжлэг хариу бичлээ'),
      lines: [t('Хүсэлт: {0}', about), t('Хариуг уншиж, үргэлжлүүлэн бичихдээ доорх холбоосоор орно уу. Энэ и-мэйлд хариулбал бидэнд хүрэхгүй.')],
      link: { label: t('Хариуг унших'), url: `${base}/support/${m.ticket_id}` },
    };
  }
  return supportInbox(m, about, base);
}
/** i18n-raw: манай ажилтанд. */
const supportInbox = (m: SupportMail, about: string, base: string): Text => ({
  subject: `${m.urgent ? 'ЯАРАЛТАЙ. ' : ''}${m.organization}: ${m.subject} (№${String(m.number)})`,
  title: m.urgent ? 'Яаралтай хүсэлт хариу хүлээж байна' : 'Хүсэлт хариу хүлээж байна',
  lines: [`Байгууллага: ${m.organization}`, `Бичсэн: ${m.user_name}`, `Хүсэлт: ${about}`],
  link: { label: 'Хүсэлтийг нээх', url: `${base}/support/${m.ticket_id}` },
});

/** Гэрээ дуусах: хаасан, 7 хоногийн өмнөх сануулга, устгасны баталгаа. Архивын 12 сарыг ил хэлнэ (ADR-0026). */
export function composeClosing(m: ClosingMail, webUrl: string): Text {
  const t = translator(m.language);
  const day = (at: Date): string => when(at, m.timezone).slice(0, 10);
  if (m.kind === 'deleted') {
    return {
      subject: t('{0}: өгөгдлийг устгасан тухай баталгаа', m.organization),
      title: t('{0}-ийн өгөгдлийг устгалаа', m.organization),
      lines: [
        t('{0}-нд машин, төхөөрөмж, жолооч, хэрэглэгч, захиалга, зураг, тайлан, байршлын бүх түүхийг ажиллаж байгаа системээс бүрмөсөн устгасан.', day(m.finished_at ?? new Date())),
        t('Шифрлэсэн нөөц хуулбарт үлдсэн нь 12 сарын дотор арилна. Нөөцийг зөвхөн аваарын үед систем сэргээхэд ашиглана.'),
        t('Нэхэмжлэл, төлбөрийн баримтыг хуулийн дагуу 10 жил хадгална.'),
      ],
      link: { label: 'Nomada', url: webUrl },
    };
  }
  const date = day(m.purge_after);
  const closed = m.kind === 'closed';
  return {
    subject: closed ? t('{0}: гэрээ зогслоо, өгөгдлөө {1}-наас өмнө татна уу', m.organization, date) : t('{0}: өгөгдөл {1}-наас хойш устна', m.organization, date),
    title: closed ? t('{0}-ийн гэрээ зогслоо', m.organization) : t('Өгөгдөл устахад 7 хүрэхгүй хоног үлдлээ'),
    lines: [
      t('Машин, жолооч, захиалга, зураг, байршлын түүх зэрэг бүх өгөгдлийг {0}-наас хойш бүрмөсөн устгана. Устгасны дараа сэргээх боломжгүй.', date),
      t('Түүнээс өмнө өгөгдлөө татаж аваарай. Нэвтэрч чадахгүй бол бидэнтэй холбогдоход татах холбоос илгээнэ.'),
      t('Үргэлжлүүлэн ашиглах бол энэ өдрөөс өмнө холбогдоорой: бүх түүх тань хэвээр сэргэнэ.'),
    ],
    link: { label: t('Өгөгдлөө татах'), url: `${webUrl}/settings/export` },
  };
}

export const plain = (t: Text): string => [t.title, '', ...t.lines, '', `${t.link.label}: ${t.link.url}`].join('\n');

/** И-мэйлийн HTML: хүснэгт, inline хэв маяг — Outlook, Gmail аль алинд. */
export function html(t: Text, settings: { label: string; url: string }, lang: Language = 'mn'): string {
  const p = (s: string): string => `<p style="margin:0 0 6px">${escape(s)}</p>`;
  return `<!doctype html><html lang="${lang}"><body style="margin:0;padding:24px 12px;background:#f3f4f2;font:15px/1.5 -apple-system,'Segoe UI',Roboto,Arial,sans-serif;color:#1b211f">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:1px solid #dfe3e0;border-radius:8px"><tr><td style="padding:24px">
<h1 style="margin:0 0 12px;font-size:19px;line-height:1.35">${escape(t.title)}</h1>
${t.lines.map(p).join('\n')}
<p style="margin:18px 0 0"><a href="${escape(t.link.url)}" style="display:inline-block;padding:9px 16px;background:#0f6b5c;color:#ffffff;border-radius:6px;text-decoration:none">${escape(t.link.label)}</a></p>
</td></tr></table>
<p style="max-width:520px;margin:14px auto 0;font-size:13px;color:#5d6763">Nomada · <a href="${escape(settings.url)}" style="color:#5d6763">${escape(settings.label)}</a></p>
</td></tr></table></body></html>`;
}

const TYPE = {
  triggered: 'alert.triggered',
  resolved: 'alert.resolved',
  test: 'webhook.test',
  webhook_disabled: 'webhook.disabled',
  order_status_changed: 'order.status_changed',
  order_arrived: 'order.arrived',
  order_delivered: 'order.delivered',
} as const;

/** docs/16 «Webhook»: `event_id` дахин оролдоход ижил, `sequence` өссөн дарааллаар. */
export function webhookBody(m: Message): string {
  const i = m.items[0];
  if (!i) throw new Error('empty message');
  if (i.payload) {
    const { occurred_at, late, ...rest } = i.payload;
    return JSON.stringify({
      event_id: i.delivery_id,
      type: TYPE[m.event],
      occurred_at: occurred_at.toISOString(),
      sequence: i.sequence,
      late,
      ...rest,
    });
  }
  const head = {
    event_id: i.delivery_id,
    type: TYPE[m.event],
    occurred_at: (m.event === 'resolved' ? i.ended_at : i.fired_at)?.toISOString() ?? i.created_at.toISOString(),
    sequence: i.sequence,
  };
  if (i.alert_id === null) return JSON.stringify(head);
  return JSON.stringify({
    ...head,
    late: i.late ?? false,
    alert: {
      id: i.alert_id,
      rule_id: i.rule_id,
      rule_name: i.rule_name,
      severity: i.severity,
      started_at: i.started_at?.toISOString(),
      fired_at: i.fired_at?.toISOString(),
      // `alert.triggered`-ийг хожуу дахин илгээсэн ч агуулга нь эхнийхтэй ижил.
      ended_at: m.event === 'resolved' ? (i.ended_at?.toISOString() ?? null) : null,
      max_speed_kmh: i.max_speed_kmh === null ? null : Math.round(i.max_speed_kmh * 10) / 10,
      sensors: i.sensors ?? [],
      message: i.message ?? null,
      ...(m.target.include_location
        ? { location: i.latitude === null || i.longitude === null ? null : { lat: i.latitude, lon: i.longitude } }
        : {}),
    },
    unit: { id: i.unit_id, name: i.unit_name, plate_number: i.plate_number },
  });
}
