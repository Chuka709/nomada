import { z } from 'zod';
import { InvoiceDoc } from '../billing/invoice-files';
import { Measures, METRIC } from '../common/measures';
import { LANGUAGES } from '../i18n/t';

/** Хүлээн авагчийн хэл, илгээх мөчид (`app.mail_language`). */
const language = z.enum(LANGUAGES).catch('mn');

// `app.claim_notifications()`-ийн мөр (db/postgres/migrations/20261231000100_alert_delivery.sql).
export const CHANNELS = ['email', 'telegram', 'webhook', 'push'] as const;
export type Channel = (typeof CHANNELS)[number];

/** `app.tg_order_webhooks()`-ийн хуулбар: төлөв өөрчлөгдсөн мөчийн агуулга. Танихгүй талбар шууд дамжина. */
const OrderPayload = z.looseObject({ occurred_at: z.coerce.date(), late: z.boolean(), order: z.looseObject({ id: z.string() }) });

/** `alerts.sensors`: хязгаар давсан мэдрэгч. */
const AlertSensor = z.object({
  name: z.string(),
  kind: z.string(),
  unit: z.string(),
  op: z.enum(['above', 'below']),
  limit: z.number(),
  value: z.number(),
});
export type AlertSensor = z.infer<typeof AlertSensor>;

const Item = z.object({
  delivery_id: z.string(),
  created_at: z.coerce.date(),
  /** Үүссэн мөч, микросекунд: ижил миллисекундэд эхэлж дууссан хоёрыг ч ялгана. */
  sequence: z.number().int(),
  alert_id: z.string().nullable(),
  rule_id: z.string().nullable(),
  rule_name: z.string().nullable(),
  severity: z.enum(['info', 'warning', 'critical']).nullable(),
  unit_id: z.string().nullable(),
  unit_name: z.string().nullable(),
  plate_number: z.string().nullable(),
  started_at: z.coerce.date().nullable(),
  fired_at: z.coerce.date().nullable(),
  ended_at: z.coerce.date().nullable(),
  max_speed_kmh: z.number().nullable(),
  sensors: z.array(AlertSensor).nullish(),
  /** Дүрмийн өөрийн текст, анхааруулга үүсэх мөчид бөглөсөн. */
  message: z.string().nullish(),
  late: z.boolean().nullable(),
  latitude: z.number().nullable(),
  longitude: z.number().nullable(),
  payload: OrderPayload.nullish(),
});
export type Item = z.infer<typeof Item>;

export const Message = z.object({
  message_id: z.string(),
  tenant_id: z.string(),
  language,
  /** Хүлээн авагчийн нэгж (`app.alert_measures`); webhook-д хүнгүй тул км. */
  measures: Measures.catch(METRIC),
  event: z.enum(['triggered', 'resolved', 'test', 'webhook_disabled', 'order_status_changed', 'order_arrived', 'order_delivered']),
  urgent: z.boolean(),
  /** Нэгтгэсэн анхааруулгын бүх тоо; `items`-д сүүлийн 10 нь. */
  total: z.number().int(),
  target: z.object({
    timezone: z.string(),
    email: z.string().nullish(),
    name: z.string().nullish(),
    chat_id: z.string().nullish(),
    /** push: хэрэглэгчийн бүртгүүлсэн хөтчүүд. */
    devices: z.array(z.object({ id: z.string(), endpoint: z.string(), p256dh: z.string(), auth: z.string() })).nullish(),
    url: z.string().nullish(),
    secret: z.string().nullish(),
    include_location: z.boolean().nullish(),
    webhook_id: z.string().nullish(),
    webhook_name: z.string().nullish(),
  }),
  items: z.array(Item).min(1),
});
export type Message = z.infer<typeof Message>;

export type Outcome =
  | { ok: true; code: number | null }
  | {
      ok: false;
      /** Тогтвортой код (UI орчуулна). Хаяг, токен, хариуны агуулга орохгүй. */
      error: string;
      code: number | null;
      /** Дахин оролдох утгагүй. */
      permanent?: boolean;
      retryAfterS?: number;
      /** Хүлээн авагч үгүй болсон: хаягийг бүртгэлээс хасна (push). */
      gone?: boolean;
      /** Хүлээн авагч биш, манай үйлчилгээ (SMTP, Telegram) өөрөө ажиллахгүй байна. */
      service?: boolean;
    };
export type Send = (m: Message) => Promise<Outcome>;

/** `app.claim_report_mails()`-ийн мөр: хуваарьт тайлан гарсан (эсвэл гараагүй) тухай. */
export const ReportMail = z
  .object({
    tenant_id: z.string(),
    language,
    id: z.string(),
    attempt: z.number().int(),
    email: z.string(),
    name: z.string(),
    schedule_name: z.string(),
    scope_label: z.string(),
    from_date: z.string(),
    to_date: z.string(),
    units: z.number().int(),
    done: z.boolean(),
  })
  .transform((r) => ({ ...r, message_id: r.id }));
export type ReportMail = z.infer<typeof ReportMail>;

/** `app.claim_invoice_mails()`-ийн мөр: гарсан нэхэмжлэл, төлөх хугацааны сануулга (ADR-0024 §4–5). */
export const InvoiceMail = z
  .object({
    tenant_id: z.string(),
    language,
    invoice_id: z.string(),
    kind: z.enum(['issued', 'due_soon', 'overdue']),
    user_id: z.string(),
    attempt: z.number().int(),
    queued_at: z.date(),
    email: z.string(),
    name: z.string(),
    outstanding: z.coerce.number(),
    doc: InvoiceDoc,
  })
  // Дахин оролдлого ижил id-тай (давхардахгүй), ажилтан дахин илгээвэл шинэ id-тай (шуудангийн програм нуухгүй).
  .transform((r) => ({ ...r, message_id: `invoice-${r.invoice_id}-${r.kind}-${r.user_id}-${String(r.queued_at.getTime())}` }));
export type InvoiceMail = z.infer<typeof InvoiceMail>;

/** `app.claim_document_mails()`-ийн мөр: дуусах дөхсөн, хэтэрсэн баримтууд, хүн бүрд өдөрт нэг (M06). */
export const DocumentMail = z
  .object({
    tenant_id: z.string(),
    language,
    user_id: z.string(),
    day: z.string(),
    attempt: z.number().int(),
    email: z.string(),
    name: z.string(),
    /** Байгууллагын цагаар илгээж буй өдөр: дахин оролдсон бол `day`-ээс хойш. */
    today: z.string(),
    total: z.number().int().min(1),
    items: z.array(
      z.object({
        unit_name: z.string(),
        plate_number: z.string().nullable(),
        kind: z.enum(['insurance', 'inspection', 'permit', 'registration', 'other']),
        title: z.string().nullable(),
        expires_on: z.string(),
      }),
    ),
  })
  .transform((r) => ({ ...r, message_id: `documents-${r.user_id}-${r.day}` }));
export type DocumentMail = z.infer<typeof DocumentMail>;

/** `app.claim_maintenance_mails()`-ийн мөр: хугацаа нь болсон, дөхсөн засвар, хүн бүрд өдөрт нэг (ADR-0053). */
export const MaintenanceMail = z
  .object({
    tenant_id: z.string(),
    language,
    user_id: z.string(),
    day: z.string(),
    attempt: z.number().int(),
    email: z.string(),
    name: z.string(),
    today: z.string(),
    total: z.number().int().min(1),
    items: z.array(
      z.object({ unit_name: z.string(), plate_number: z.string().nullable(), name: z.string(), state: z.enum(['soon', 'overdue']), due_on: z.string().nullable() }),
    ),
  })
  .transform((r) => ({ ...r, message_id: `maintenance-${r.user_id}-${r.day}` }));
export type MaintenanceMail = z.infer<typeof MaintenanceMail>;

const Machines = z.object({ total: z.number().int(), machines: z.number().int(), units: z.array(z.string()) });
export type Machines = z.infer<typeof Machines>;
/** `app.claim_morning_briefs()`-ийн мөр: өглөөний товч мэдээ (ADR-0050). */
export const MorningBrief = z
  .object({
    tenant_id: z.string(),
    language,
    user_id: z.string(),
    day: z.string(),
    attempt: z.number().int(),
    email: z.string(),
    name: z.string(),
    /** Telegram-аа холбож, асаасан бол. */
    chat_id: z.string().nullable(),
    content: z.object({
      alerts: z
        .object({
          total: z.number().int(),
          critical: z.number().int(),
          unassigned: z.number().int(),
          /** Олонтойгоос нь. */
          owners: z.array(z.object({ name: z.string(), n: z.number().int() })),
        })
        .optional(),
      orders: Machines.optional(),
      silent: z.union([z.object({ unknown: z.literal(true) }), Machines]).optional(),
      licences: Machines.optional(),
      documents: Machines.optional(),
      maintenance: Machines.optional(),
    }),
  })
  .transform((r) => ({ ...r, message_id: `brief-${r.user_id}-${r.day}` }));
export type MorningBrief = z.infer<typeof MorningBrief>;

/** `app.claim_login_mails()`-ийн мөр: танихгүй төхөөрөмжөөс нэвтэрсэн (M09). */
export const LoginMail = z
  .object({
    tenant_id: z.string(),
    language,
    user_id: z.string(),
    session_id: z.string(),
    attempt: z.number().int(),
    email: z.string(),
    name: z.string(),
    browser: z.string().nullable(),
    os: z.string().nullable(),
    signed_in_at: z.date(),
    timezone: z.string(),
  })
  .transform((r) => ({ ...r, message_id: `login-${r.user_id}-${String(r.signed_in_at.getTime())}` }));
export type LoginMail = z.infer<typeof LoginMail>;

/** `app.claim_data_export_mails()`-ийн мөр: байгууллагын өгөгдлийг татах холбоос эзэнд (M09). */
export const DataExportMail = z
  .object({
    tenant_id: z.string(),
    language,
    export_id: z.string(),
    user_id: z.string(),
    attempt: z.number().int(),
    queued_at: z.date(),
    email: z.string(),
    name: z.string(),
    organization: z.string(),
    timezone: z.string(),
    bytes: z.coerce.number(),
    expires_at: z.date(),
  })
  .transform((r) => ({ ...r, message_id: `export-${r.export_id}-${r.user_id}-${String(r.queued_at.getTime())}` }));
export type DataExportMail = z.infer<typeof DataExportMail>;

/** `app.claim_closing_mails()`-ийн мөр: гэрээ дууссан байгууллагын эзэнд (M09). */
export const ClosingMail = z
  .object({
    id: z.string(),
    kind: z.enum(['closed', 'reminder', 'deleted']),
    language,
    attempt: z.number().int(),
    email: z.string(),
    organization: z.string(),
    timezone: z.string(),
    purge_after: z.date(),
    finished_at: z.date().nullable(),
  })
  .transform((r) => ({ ...r, message_id: `closing-${r.id}` }));
export type ClosingMail = z.infer<typeof ClosingMail>;

/** `app.claim_support_mails()`-ийн мөр: `inbox` — манай дэмжлэгийн хайрцаг (хаяггүй), `reply` — хүсэлт бичсэн хүн. */
export const SupportMail = z
  .object({
    tenant_id: z.string(),
    language,
    id: z.string(),
    attempt: z.number().int(),
    kind: z.enum(['inbox', 'reply']),
    ticket_id: z.string(),
    number: z.coerce.number().int(),
    subject: z.string(),
    category: z.string(),
    urgent: z.boolean(),
    organization: z.string(),
    user_name: z.string(),
    email: z.string().nullable(),
  })
  .transform((r) => ({ ...r, message_id: `support-${r.id}` }));
export type SupportMail = z.infer<typeof SupportMail>;

/** `app.claim_driver_pushes()`-ийн мөр: жолоочийн нэг төхөөрөмж рүү явах мэдэгдэл (ADR-0022 §7). */
export const DriverPush = z
  .object({
    tenant_id: z.string(),
    device_id: z.string(),
    kind: z.enum(['message', 'route']),
    claim_id: z.string(),
    endpoint: z.string(),
    p256dh: z.string(),
    auth: z.string(),
  })
  .transform((r) => ({ ...r, message_id: r.claim_id }));
export type DriverPush = z.infer<typeof DriverPush>;
