// Анхааруулгын хүргэлт (M02, ADR-0019 §7): хэрэглэгчийн өөрийн сувгууд, байгууллагын webhook.
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';

const Severity = z.enum(['info', 'warning', 'critical']);
export const DeliveryStatus = z.enum(['pending', 'sent', 'failed', 'skipped']);
export type DeliveryStatus = z.infer<typeof DeliveryStatus>;

const TestResult = z.object({ status: DeliveryStatus, error: z.string().nullable() }).nullable();
export type TestResult = z.infer<typeof TestResult>;
const MyNotifications = z.object({
  email: z.object({ address: z.string(), enabled: z.boolean(), last_test: TestResult }),
  telegram: z.object({
    available: z.boolean(),
    linked: z.boolean(),
    name: z.string().nullable(),
    enabled: z.boolean(),
    last_test: TestResult,
  }),
  // Хуучин API-д байхгүй: вэб түрүүлж шинэчлэгдсэн ч хуудас нээгдэнэ.
  push: z.object({ public_key: z.string().nullable(), devices: z.number(), last_test: TestResult }).optional(),
  min_severity: Severity,
  quiet_hours: z.object({ from: z.string(), to: z.string() }).nullable(),
  timezone: z.string(),
  // Админ асаана (ADR-0050). Хуучин API-д байхгүй.
  morning_brief: z.boolean().optional(),
});
export type MyNotifications = z.infer<typeof MyNotifications>;
export type UserChannel = 'email' | 'telegram' | 'push';

const ME = 'me/notifications';
export async function getMine(fetchFn: typeof fetch = fetch): Promise<MyNotifications> {
  return parse(MyNotifications, await call(ME, {}, fetchFn));
}
export async function saveMine(n: MyNotifications, fetchFn: typeof fetch = fetch): Promise<MyNotifications> {
  const body = {
    email_enabled: n.email.enabled,
    telegram_enabled: n.telegram.enabled,
    min_severity: n.min_severity,
    quiet_hours: n.quiet_hours,
  };
  return parse(MyNotifications, await call(ME, json('PUT', body), fetchFn));
}
const Link = z.object({ url: z.url({ protocol: /^https$/, hostname: /^t\.me$/ }), expires_at: z.string() });
export type TelegramLink = z.infer<typeof Link>;
export async function createLink(fetchFn: typeof fetch = fetch): Promise<TelegramLink> {
  return parse(Link, await call(`${ME}/telegram-link`, { method: 'POST' }, fetchFn));
}
export async function removeLink(fetchFn: typeof fetch = fetch): Promise<void> {
  await call(`${ME}/telegram-link`, { method: 'DELETE' }, fetchFn);
}
export async function addPushDevice(
  d: { endpoint: string; p256dh: string; auth: string },
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  return parse(z.object({ id: z.string() }), await call(`${ME}/push-devices`, json('POST', d), fetchFn)).id;
}
export async function removePushDevice(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(`${ME}/push-devices/${encodeURIComponent(id)}`, { method: 'DELETE' }, fetchFn);
}
export async function testMine(channel: UserChannel, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(`${ME}/test`, json('POST', { channel }), fetchFn);
}

export const WEBHOOK_EVENTS = [
  'alert.triggered',
  'alert.resolved',
  'order.status_changed',
  'order.arrived',
  'order.delivered',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
const Webhook = z.object({
  id: z.string(),
  name: z.string(),
  url: z.string(),
  enabled: z.boolean(),
  min_severity: Severity,
  include_location: z.boolean(),
  events: z.array(z.enum(WEBHOOK_EVENTS)),
  failing_since: z.string().nullable(),
  auto_disabled_at: z.string().nullable(),
});
export type Webhook = z.infer<typeof Webhook>;
export type WebhookInput = Pick<Webhook, 'name' | 'url' | 'min_severity' | 'include_location' | 'events'>;
const Delivery = z.object({
  id: z.string(),
  event: z.string(),
  status: DeliveryStatus,
  attempts: z.number(),
  response_code: z.number().nullable(),
  duration_ms: z.number().nullable(),
  error: z.string().nullable(),
  created_at: z.string(),
  next_attempt_at: z.string().nullable(),
  alert: z.object({ id: z.string(), rule_name: z.string(), unit_name: z.string() }).nullable(),
  order: z
    .object({
      id: z.string(),
      number: z.number(),
      external_id: z.string().nullable(),
      status: z.string(),
      unit_name: z.string().nullable(),
    })
    .nullable(),
});
export type Delivery = z.infer<typeof Delivery>;

const hook = (id: string, rest = ''): string => `webhooks/${encodeURIComponent(id)}${rest}`;
export async function listWebhooks(fetchFn: typeof fetch = fetch): Promise<Webhook[]> {
  return parse(z.object({ data: z.array(Webhook) }), await call('webhooks', {}, fetchFn)).data;
}
export async function createWebhook(
  input: WebhookInput,
  fetchFn: typeof fetch = fetch,
): Promise<{ webhook: Webhook; secret: string }> {
  return parse(
    z.object({ webhook: Webhook, secret: z.string() }),
    await call('webhooks', json('POST', input), fetchFn),
  );
}
export async function updateWebhook(
  id: string,
  patch: Partial<WebhookInput & { enabled: boolean }>,
  fetchFn: typeof fetch = fetch,
): Promise<Webhook> {
  return parse(Webhook, await call(hook(id), json('PATCH', patch), fetchFn));
}
export async function deleteWebhook(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(hook(id), { method: 'DELETE' }, fetchFn);
}
export async function rotateSecret(id: string, fetchFn: typeof fetch = fetch): Promise<string> {
  return parse(z.object({ secret: z.string() }), await call(hook(id, '/secret'), { method: 'POST' }, fetchFn)).secret;
}
export async function testWebhook(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(hook(id, '/test'), { method: 'POST' }, fetchFn);
}
export async function listDeliveries(id: string, fetchFn: typeof fetch = fetch): Promise<Delivery[]> {
  return parse(z.object({ data: z.array(Delivery) }), await call(hook(id, '/deliveries'), {}, fetchFn)).data;
}
export async function retryDelivery(id: string, delivery: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(hook(id, `/deliveries/${encodeURIComponent(delivery)}/retry`), { method: 'POST' }, fetchFn);
}
