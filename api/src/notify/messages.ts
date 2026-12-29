import { amount, invoiceTitle } from '../billing/invoice-files';
import type { AlertSensor, ClosingMail, DataExportMail, DocumentMail, InvoiceMail, Item, LoginMail, Message, ReportMail, SupportMail } from './types';

// Мэдэгдлийн агуулга. Гадаад сувагт жолоочийн нэр, яг координат орохгүй — холбоосоор нэвтэрч үзнэ (ADR-0019 §7).

const SEVERITY = { info: 'Мэдээлэл', warning: 'Анхааруулга', critical: 'Ноцтой' } as const;
const label = (i: Item): string => SEVERITY[i.severity ?? 'info'];
const unit = (i: Item): string =>
  i.plate_number && i.plate_number !== i.unit_name ? `${i.unit_name ?? ''} (${i.plate_number})` : (i.unit_name ?? '');

const measure = (v: number, unit: string): string => `${String(v).replace('-', '−')}${unit ? ` ${unit}` : ''}`;
/** «Тэжээл: 21.4 В». Хязгаартайгаа ижил болтол тоймлохгүй: «21.996 В (хязгаар 22 В)». */
function reading(s: AlertSensor): string {
  if (s.kind === 'digital') return `${s.name}: ${s.value === 0 ? 'үгүй' : 'тийм'}`;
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
  const zone = m.target.timezone;
  const [first] = m.items;
  if (m.event === 'test' || !first) {
    return {
      subject: 'Туршилтын мэдэгдэл',
      title: 'Туршилтын мэдэгдэл',
      lines: ['Энэ суваг зөв тохируулагдсан байна. Анхааруулга ийм хэлбэрээр ирнэ.'],
      link: { label: 'Мэдэгдлийн тохиргоо', url: `${webUrl}/settings/notifications` },
    };
  }
  if (m.event === 'webhook_disabled') {
    const name = m.target.webhook_name ?? '';
    return {
      subject: `«${name}» webhook зогслоо`,
      title: `«${name}» webhook зогслоо`,
      lines: [
        'Хүлээн авагч 3 хоног дараалан хариу өгөөгүй тул илгээхээ зогсоолоо.',
        'Хүлээн авагчаа шалгаад тохиргооноос дахин асаана уу. Энэ хооронд гарсан анхааруулга анхааруулгын төвд байгаа.',
      ],
      link: { label: 'Webhook-ийн тохиргоо', url: `${webUrl}/settings/webhooks` },
    };
  }
  if (m.total > 1) {
    const rest = m.total - m.items.length;
    return {
      subject: `${String(m.total)} шинэ анхааруулга`,
      title: `${String(m.total)} шинэ анхааруулга`,
      lines: [
        ...m.items.map((i) => clip(`${when(i.fired_at, zone)} · ${unit(i)} · ${i.message ? `${i.message} (${label(i)})` : [`${i.rule_name ?? ''} (${label(i)})`, ...(i.sensors ?? []).map(reading)].join(' · ')}`, MAX_LINE)),
        ...(rest > 0 ? [`ба өөр ${String(rest)}`] : []),
      ],
      link: { label: 'Анхааруулгын төв', url: `${webUrl}/alerts` },
    };
  }
  return {
    subject: `${label(first)}: ${first.message ? clip(first.message, MAX_SUBJECT) : `${first.rule_name ?? ''} — ${first.unit_name ?? ''}`}`,
    title: first.message ?? first.rule_name ?? '',
    lines: [
      ...(first.message ? [`Дүрэм: ${first.rule_name ?? ''}`] : []),
      `Машин: ${unit(first)}`,
      `Түвшин: ${label(first)}`,
      `Цаг: ${when(first.fired_at, zone)}`,
      ...(first.sensors ?? []).map((s) => (s.kind === 'digital' ? reading(s) : `${reading(s)} (хязгаар ${measure(s.limit, s.unit)})`)),
      ...(first.max_speed_kmh !== null && first.max_speed_kmh >= 1
        ? [`Дээд хурд: ${String(Math.round(first.max_speed_kmh))} км/ц`]
        : []),
    ],
    link: { label: 'Дэлгэрэнгүй', url: `${webUrl}/alerts?id=${first.alert_id ?? ''}` },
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
}
const MAX_PUSH_TITLE = 120;
const MAX_PUSH_BODY = 600;
export function composePush(m: Message): PushNote {
  const [first] = m.items;
  if (m.event === 'test' || !first) {
    return {
      title: 'Туршилтын мэдэгдэл',
      body: 'Nomada хаалттай байхад анхааруулга ингэж ирнэ',
      tag: 'test',
      path: '/settings/notifications',
      severity: 'info',
      test: true,
    };
  }
  const time = (i: Item): string => when(i.fired_at, m.target.timezone).slice(-5);
  const severity: PushNote['severity'] = (['critical', 'warning'] as const).find((s) => m.items.some((i) => i.severity === s)) ?? 'info';
  const base = { tag: first.alert_id ?? m.message_id, severity, test: false };
  if (m.total > 1) {
    const shown = m.items.slice(0, 3).map((i) => clip(`${time(i)} · ${unit(i)} · ${i.rule_name ?? ''}`, 150));
    const rest = m.total - shown.length;
    return {
      ...base,
      title: `${String(m.total)} шинэ анхааруулга`,
      body: [...shown, ...(rest > 0 ? [`ба өөр ${String(rest)}`] : [])].join('\n'),
      path: '/alerts',
    };
  }
  const tail = `${label(first)} · ${time(first)}`;
  const detail = first.message ?? (first.sensors ?? []).map(reading).join(' · ');
  return {
    ...base,
    title: clip(first.message ? (first.rule_name ?? '') : `${first.rule_name ?? ''} — ${unit(first)}`, MAX_PUSH_TITLE),
    body: [...(detail ? [clip(detail, MAX_PUSH_BODY)] : []), first.message ? clip(`${unit(first)} · ${tail}`, 200) : tail].join('\n'),
    path: `/alerts?id=${first.alert_id ?? ''}`,
  };
}

export function composeReport(r: ReportMail, webUrl: string): Text {
  const days = r.from_date === r.to_date ? r.from_date : `${r.from_date} – ${r.to_date}`;
  const units = r.scope_label === 'Бүх машин' || r.units > 1 ? `${r.scope_label} (нийт ${String(r.units)})` : r.scope_label;
  const lines = [`Хугацаа: ${days}`, `Машин: ${units}`];
  return r.done
    ? {
        subject: `Тайлан: ${r.schedule_name}, ${days}`,
        title: r.schedule_name,
        lines: [...lines, 'Нэвтэрч үзнэ. Excel, PDF, CSV файлаар татаж болно. 30 хоног хадгалагдана.'],
        link: { label: 'Тайланг нээх', url: `${webUrl}/reports?id=${r.id}` },
      }
    : {
        subject: `Тайлан гарсангүй: ${r.schedule_name}, ${days}`,
        title: `«${r.schedule_name}» тайлан гарсангүй`,
        lines: [...lines, 'Шалтгааныг тайлангийн хуудаснаас харж, дахин захиална уу. Дараагийн тайлан хуваарийн дагуу гарна.'],
        link: { label: 'Дэлгэрэнгүй', url: `${webUrl}/reports?id=${r.id}` },
      };
}

export function composeInvoice(m: InvoiceMail, webUrl: string): Text {
  const d = m.doc;
  const number = d.number ?? '';
  const link = { label: 'Нэхэмжлэлийг нээх', url: `${webUrl}/settings/invoices?id=${m.invoice_id}` };
  if (d.kind === 'correction') {
    return {
      subject: `Залруулгын нэхэмжлэл ${number}`,
      title: `Залруулгын нэхэмжлэл ${number}`,
      lines: [`${d.corrects?.number ?? ''} нэхэмжлэлийг залруулсан дүн: ${amount(d.total)} ₮`, 'Төлөх үлдэгдэл үүгээр өөрчлөгдсөн. PDF хавсаргав.'],
      link,
    };
  }
  const pay = d.seller
    ? [`Данс: ${d.seller.bank_name}, ${d.seller.bank_account}, ${d.seller.name}`, `Гүйлгээний утга: ${number}`]
    : [];
  const due = `Төлөх хугацаа: ${d.due_on ?? ''}`;
  if (m.kind === 'issued') {
    const zero = m.outstanding <= 0;
    return {
      subject: `${invoiceTitle(d)}: ${amount(d.total)} ₮`,
      title: invoiceTitle(d),
      lines: [`Дугаар: ${number}`, `Нийт дүн: ${amount(d.total)} ₮`, ...(zero ? ['Төлөх дүнгүй.'] : [due, ...pay]), 'Нэхэмжлэлийг хавсаргав.'],
      link,
    };
  }
  const late = m.kind === 'overdue';
  return {
    subject: late ? `Төлбөрийн хугацаа хэтэрсэн: ${number}` : `Төлбөрийн сануулга: ${number}, ${d.due_on ?? ''}`,
    title: late ? 'Төлбөрийн хугацаа хэтэрсэн' : 'Төлөх хугацаа дөхөж байна',
    lines: [
      `Нэхэмжлэл: ${number}`,
      `Төлөх үлдэгдэл: ${amount(m.outstanding)} ₮`,
      due,
      ...pay,
      late ? 'Төлөөгүй хэвээр бол вэб, аппын эрх хязгаарлагдаж болно. Саяхан төлсөн бол энэ захидлыг үл тооно уу.' : 'Төлсөн бол энэ захидлыг үл тооно уу.',
    ],
    link,
  };
}

const DOCUMENT = { insurance: 'Даатгал', inspection: 'Техникийн үзлэг', permit: 'Зөвшөөрөл', registration: 'Гэрчилгээ', other: 'Бусад' } as const;
const DAY_MS = 86_400_000;

/** Дугаар, олгосон байгууллагыг бичихгүй: и-мэйлд зөвхөн аль машины юу, хэзээ дуусахыг. */
export function composeDocuments(m: DocumentMail, webUrl: string): Text {
  const left = (d: string): number => Math.round((Date.parse(d) - Date.parse(m.today)) / DAY_MS);
  const what = (i: DocumentMail['items'][number]): string => (i.kind === 'other' ? (i.title ?? DOCUMENT.other) : DOCUMENT[i.kind] + (i.title ? ` (${i.title})` : ''));
  const machine = (i: DocumentMail['items'][number]): string =>
    i.plate_number && i.plate_number !== i.unit_name ? `${i.unit_name} (${i.plate_number})` : i.unit_name;
  const when = (n: number): string => (n < 0 ? `${String(-n)} хоногийн өмнө дууссан` : n === 0 ? 'өнөөдөр дуусна' : `${String(n)} хоног үлдсэн`);
  const rest = m.total - m.items.length;
  const [one] = m.items;
  const title = m.total === 1 && one ? `${machine(one)}: ${what(one)} ${when(left(one.expires_on))}` : `${String(m.total)} баримтын хугацааг шалгана уу`;
  return {
    subject: title,
    title,
    lines: [
      ...m.items.map((i) => `${machine(i)} · ${what(i)} · ${i.expires_on}, ${when(left(i.expires_on))}`),
      ...(rest > 0 ? [`ба өөр ${String(rest)}`] : []),
      'Сунгасан бол шинэ баримтыг нэмнэ үү: хуучных нь сануулга зогсоно.',
    ],
    link: { label: 'Баримтуудыг нээх', url: `${webUrl}/units/documents` },
  };
}

/** IP бичихгүй: хуудсанд нь байгаа. */
export function composeLogin(m: LoginMail, webUrl: string): Text {
  const device = [m.browser, m.os].filter(Boolean).join(', ') || 'Танигдаагүй хөтөч';
  return {
    subject: `Шинэ төхөөрөмжөөс нэвтэрлээ: ${device}`,
    title: 'Таны бүртгэлээр шинэ төхөөрөмжөөс нэвтэрлээ',
    lines: [
      `Төхөөрөмж: ${device}`,
      `Цаг: ${when(m.signed_in_at, m.timezone)} (${m.timezone})`,
      'Та өөрөө нэвтэрсэн бол юу ч хийх шаардлагагүй.',
      'Та биш бол тэр төхөөрөмжийг гаргаад, нууц үгээ солино уу.',
    ],
    link: { label: 'Нэвтэрсэн төхөөрөмжөө шалгах', url: `${webUrl}/settings/sessions` },
  };
}

const fileSize = (n: number): string => (n < 1024 * 1024 ? '1 МБ-аас бага' : n < 1024 ** 3 ? `${String(Math.round(n / 1024 ** 2))} МБ` : `${(n / 1024 ** 3).toFixed(1)} ГБ`);
/** Token нь `#`-ийн ард: серверийн лог, Referer-т үлдэхгүй. */
export function composeDataExport(m: DataExportMail, token: string, webUrl: string): Text {
  return {
    subject: `${m.organization}: өгөгдлөө татах холбоос`,
    title: `${m.organization}-ийн өгөгдөл бэлэн боллоо`,
    lines: [
      `Хэмжээ: ${fileSize(m.bytes)}`,
      `Холбоос хүчинтэй: ${when(m.expires_at, m.timezone)} хүртэл`,
      'Машин, жолооч, захиалга, байршлын түүх зэрэг байгууллагын бүх өгөгдөл багтсан. Холбоосыг бусдад бүү дамжуулаарай: нууц үггүй нээгдэнэ.',
    ],
    link: { label: 'Өгөгдлөө татах', url: `${webUrl}/export#${token}` },
  };
}

/** Дэмжлэгийн хүсэлт: мессежийн агуулга орохгүй, холбоосоор нэвтэрч уншина. */
export function composeSupport(m: SupportMail, base: string): Text {
  const about = `№${String(m.number)} «${m.subject}»`;
  if (m.kind === 'reply') {
    return {
      subject: `Таны хүсэлтэд хариу ирлээ: №${String(m.number)}`,
      title: 'Nomada-гийн дэмжлэг хариу бичлээ',
      lines: [`Хүсэлт: ${about}`, 'Хариуг уншиж, үргэлжлүүлэн бичихдээ доорх холбоосоор орно уу. Энэ и-мэйлд хариулбал бидэнд хүрэхгүй.'],
      link: { label: 'Хариуг унших', url: `${base}/support/${m.ticket_id}` },
    };
  }
  return {
    subject: `${m.urgent ? 'ЯАРАЛТАЙ. ' : ''}${m.organization}: ${m.subject} (№${String(m.number)})`,
    title: m.urgent ? 'Яаралтай хүсэлт хариу хүлээж байна' : 'Хүсэлт хариу хүлээж байна',
    lines: [`Байгууллага: ${m.organization}`, `Бичсэн: ${m.user_name}`, `Хүсэлт: ${about}`],
    link: { label: 'Хүсэлтийг нээх', url: `${base}/support/${m.ticket_id}` },
  };
}
/** Гэрээ дуусах: хаасан, 7 хоногийн өмнөх сануулга, устгасны баталгаа. Архивын 12 сарыг ил хэлнэ (ADR-0026). */
export function composeClosing(m: ClosingMail, webUrl: string): Text {
  const day = (at: Date): string => when(at, m.timezone).slice(0, 10);
  if (m.kind === 'deleted') {
    return {
      subject: `${m.organization}: өгөгдлийг устгасан тухай баталгаа`,
      title: `${m.organization}-ийн өгөгдлийг устгалаа`,
      lines: [
        `${day(m.finished_at ?? new Date())}-нд машин, төхөөрөмж, жолооч, хэрэглэгч, захиалга, зураг, тайлан, байршлын бүх түүхийг ажиллаж байгаа системээс бүрмөсөн устгасан.`,
        'Шифрлэсэн нөөц хуулбарт үлдсэн нь 12 сарын дотор арилна. Нөөцийг зөвхөн аваарын үед систем сэргээхэд ашиглана.',
        'Нэхэмжлэл, төлбөрийн баримтыг хуулийн дагуу 10 жил хадгална.',
      ],
      link: { label: 'Nomada', url: webUrl },
    };
  }
  const date = day(m.purge_after);
  return {
    subject: m.kind === 'closed' ? `${m.organization}: гэрээ зогслоо, өгөгдлөө ${date}-наас өмнө татна уу` : `${m.organization}: өгөгдөл ${date}-наас хойш устна`,
    title: m.kind === 'closed' ? `${m.organization}-ийн гэрээ зогслоо` : 'Өгөгдөл устахад 7 хүрэхгүй хоног үлдлээ',
    lines: [
      `Машин, жолооч, захиалга, зураг, байршлын түүх зэрэг бүх өгөгдлийг ${date}-наас хойш бүрмөсөн устгана. Устгасны дараа сэргээх боломжгүй.`,
      'Түүнээс өмнө өгөгдлөө татаж аваарай. Нэвтэрч чадахгүй бол бидэнтэй холбогдоход татах холбоос илгээнэ.',
      'Үргэлжлүүлэн ашиглах бол энэ өдрөөс өмнө холбогдоорой: бүх түүх тань хэвээр сэргэнэ.',
    ],
    link: { label: 'Өгөгдлөө татах', url: `${webUrl}/settings/export` },
  };
}

export const plain = (t: Text): string => [t.title, '', ...t.lines, '', `${t.link.label}: ${t.link.url}`].join('\n');

/** И-мэйлийн HTML: хүснэгт, inline хэв маяг — Outlook, Gmail аль алинд. */
export function html(t: Text, settings: { label: string; url: string }): string {
  const p = (s: string): string => `<p style="margin:0 0 6px">${escape(s)}</p>`;
  return `<!doctype html><html lang="mn"><body style="margin:0;padding:24px 12px;background:#f3f4f2;font:15px/1.5 -apple-system,'Segoe UI',Roboto,Arial,sans-serif;color:#1b211f">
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
  if (!i) throw new Error('хоосон мессеж');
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
